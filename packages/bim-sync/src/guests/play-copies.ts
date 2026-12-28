import { elementsOfKind, GuestViewUnavailable, makePlayCopy, updatePlayCopy, walkLooks, type ModelState, type PlayCopy, type PlayLeftOut } from "@permitzip/bim-kernel";
import type { GuestServerMessage } from "./protocol";

/** How long the copy may be worked on before everyone else's messages get their turn. */
const TURN_MS = 8;
/** Edits arrive in bursts (a drag, a script). Guests hear of a burst once. */
const SETTLE_MS = 150;
const TRY_AGAIN_MS = 2000;
/** An edit of more than this is made into a fresh copy, which is made a bit at a time. */
const CHANGE_IDS = 500;
/** Past this, one change costs a guest more than a fresh copy, which is compressed. */
const CHANGE_CHARS = 512 * 1024;
/** Changes kept while a copy is being packed, for whoever is waiting for it. Past this, packing starts over. */
const KEPT_CHARS = 8 * 1024 * 1024;
/** After packing, rest this many times as long as it took. So someone who reconnects over and over while the building changes gets a quarter of the server's time at most. */
const REST = 3;
/** A multiple of three, so each piece is whole base64. */
const PIECE_BYTES = 192 * 1024;

/** One packed copy and every change since, ready to send: the same text for everyone who may have it. */
interface Packed {
  readonly pieces: Promise<readonly string[]>;
  readonly since: string[];
  sinceChars: number;
  /** It holds every edit up to this one. Whoever came after a later one gets another copy: this one still says how things were. */
  upTo: number;
  /** Nothing that guests get has changed since packing began. */
  current: boolean;
  done: boolean;
}

export interface PlayCopiesPort {
  head(): Promise<ModelState>;
  /** To every guest who has the building. */
  changed(text: string): void;
  /** Everything they have is out of date: send the copy again. */
  replaced(): void;
}

/** The link closed before the copy was ready. Not a fault: whoever waited for it is out too. */
export class GuestsClosed extends Error {}

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const message = (sent: GuestServerMessage): string => JSON.stringify(sent);

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/**
 * Its JSON, compressed as it is written, so a big building is never one long
 * text in memory. An edit can land while this runs. What it changed is sent
 * after the copy too, so it doesn't matter which of the two versions is in it.
 * Stops where it is once nobody wants it.
 */
async function gzipped(copy: PlayCopy, wanted: () => boolean): Promise<Uint8Array> {
  const zip = new CompressionStream("gzip");
  const out = new Response(zip.readable).arrayBuffer();
  const writer = zip.writable.getWriter();
  const encoder = new TextEncoder();
  const { elements, ...model } = copy.model;
  let text = `{"startViewId":${JSON.stringify(copy.startViewId)},"model":${JSON.stringify(model).slice(0, -1)},"elements":{`;
  let first = true;
  let since = performance.now();
  for (const id in elements) {
    text += `${first ? "" : ","}${JSON.stringify(id)}:${JSON.stringify(elements[id])}`;
    first = false;
    if (performance.now() - since < TURN_MS) continue;
    await writer.write(encoder.encode(text));
    text = "";
    await turn();
    if (!wanted()) {
      out.catch(() => undefined);
      await writer.abort();
      throw new Error("the guests' copy was replaced while it was being packed");
    }
    since = performance.now();
  }
  await writer.write(encoder.encode(`${text}}}}`));
  await writer.close();
  return new Uint8Array(await out);
}

async function piecesOf(copy: PlayCopy, wanted: () => boolean): Promise<readonly string[]> {
  const bytes = await gzipped(copy, wanted);
  const count = Math.ceil(bytes.length / PIECE_BYTES);
  const pieces: string[] = [];
  for (let index = 0; index < count; index += 1) {
    pieces.push(message({ type: "play_copy", revision: copy.model.revision, index, count, data: base64(bytes.subarray(index * PIECE_BYTES, (index + 1) * PIECE_BYTES)) }));
    await turn();
  }
  return pieces;
}

/**
 * The building as guests may have it, for one open model. It is made once,
 * however many of them come in, and follows the edits after that. Nothing of
 * it is kept while nobody may come in.
 *
 * It is packed for sending one at a time, however many come in and however
 * often. Someone gets a packed copy only if it holds every edit from before
 * they came, so nothing deleted or changed by then is in it.
 */
export class PlayCopies {
  private opened = false;
  private copy: PlayCopy | null = null;
  private making: Promise<PlayCopy> | null = null;
  private packed: Packed | null = null;
  private readonly touched = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private following = false;
  /** How many edits there have been, and how many of them the copy has. */
  private edits = 0;
  private upTo = 0;
  private wake: (() => void)[] = [];
  private restUntil = 0;
  /** Counts what makes work already under way worthless. */
  private round = 0;
  private view: string | null = null;

  constructor(private readonly port: PlayCopiesPort) {}

  /** Guests may come in, and start in this view (or the one the model has for them). Answers which, once their copy is made. */
  async open(startViewId: string | null): Promise<string | null> {
    this.opened = true;
    if (startViewId !== this.view) {
      this.view = startViewId;
      this.restart();
    }
    return (await this.made()).startViewId;
  }

  /** Whether guests have this record. Nothing said about one they don't have reaches them. */
  has(id: string): boolean {
    return this.copy !== null && Object.hasOwn(this.copy.model.elements, id);
  }

  /** What stays out of their copy as it is now, edits included. */
  async leftOut(): Promise<PlayLeftOut> {
    return (await this.made()).leftOut;
  }

  /** Whether the building guests have now is drawn from this mesh file. Never once the link is closed. */
  names(digest: string): Promise<boolean> {
    return this.said((copy) => copy.meshFiles.has(digest));
  }

  /** Whether a walk of the building guests have now dresses somebody as this. Never once the link is closed. */
  wears(typeId: string): Promise<boolean> {
    return this.said(({ model }) => elementsOfKind(model.elements, "view").some(({ props }) => props && walkLooks(props).includes(typeId)));
  }

  private async said(of: (copy: PlayCopy) => boolean): Promise<boolean> {
    try { return of(await this.made()); }
    catch (err) {
      if (err instanceof GuestsClosed || err instanceof GuestViewUnavailable) return false;
      throw err;
    }
  }

  /** Nobody may come in. What was under way ends unfinished, and whoever waits for it gets `GuestsClosed`. */
  close(): void {
    this.opened = false;
    this.view = null;
    this.restUntil = 0;
    this.forget();
  }

  private forget(): void {
    this.round += 1;
    this.copy = null;
    this.packed = null;
    this.making = null;
    this.touched.clear();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.wakeAll();
  }

  private wakeAll(): void {
    for (const wake of this.wake.splice(0)) wake();
  }

  /** The model was replaced under everyone (a branch moved onto a newer Main), so nothing made from it holds. */
  restart(): void {
    const had = this.copy !== null;
    this.forget();
    if (had) this.port.replaced();
  }

  /** The copy to send someone who just came in: its pieces, then the changes since. Call `since` as the pieces go out. */
  async current(): Promise<{ readonly pieces: readonly string[]; readonly since: readonly string[] }> {
    const came = this.edits;
    for (;;) {
      await this.made();
      // Even a cached read yields. The link could have closed or restarted before packing began.
      const { copy, packed: was } = this;
      if (!copy) continue;
      if (this.upTo < came) {
        await new Promise<void>((resolve) => this.wake.push(resolve));
        continue;
      }
      if (was && was.upTo < came && !was.done) {
        // Too old for them, and others wait for it. Everyone who comes while it is packed shares the next one.
        await was.pieces.catch(() => undefined);
        continue;
      }
      const fits = was && was.upTo >= came ? was : null;
      const rest = this.restUntil - performance.now();
      if (!fits && rest > 0) {
        await new Promise((resolve) => setTimeout(resolve, rest));
        continue;
      }
      const packed = fits ?? this.pack(copy);
      const pieces = await packed.pieces.catch((err: unknown) => {
        if (this.packed !== packed) return null;
        this.packed = null;
        throw err;
      });
      // Otherwise too much changed while it was being packed, or the link closed.
      if (pieces && this.packed === packed) return { pieces, since: packed.since };
    }
  }

  private pack(copy: PlayCopy): Packed {
    const packed: Packed = { pieces: piecesOf(copy, () => this.packed === packed), since: [], sinceChars: 0, upTo: this.upTo, current: true, done: false };
    const from = performance.now();
    const done = () => {
      packed.done = true;
      const now = performance.now();
      this.restUntil = now + REST * (now - from);
    };
    packed.pieces.then(done, done);
    this.packed = packed;
    return packed;
  }

  edited(ids: Iterable<string>, waitMs = SETTLE_MS): void {
    this.edits += 1;
    this.follows(ids, waitMs);
  }

  private follows(ids: Iterable<string>, waitMs = SETTLE_MS): void {
    if (!this.copy && !this.making) return;
    for (const id of ids) this.touched.add(id);
    this.timer ??= setTimeout(() => void this.follow(), waitMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private made(): Promise<PlayCopy> {
    if (!this.opened) return Promise.reject(new GuestsClosed());
    if (this.copy) return Promise.resolve(this.copy);
    return (this.making ??= this.make());
  }

  private async make(): Promise<PlayCopy> {
    const round = this.round;
    try {
      // Edits from here on are followed once it is made, whether or not this read has them already.
      this.touched.clear();
      const upTo = this.edits;
      const head = await this.port.head();
      if (round !== this.round) return await this.made();
      const making = makePlayCopy(head, this.view);
      let since = performance.now();
      for (let step = making.next(); ; step = making.next()) {
        if (step.done) {
          // Pin the arrival view a script supplied, too. If it disappears when
          // a branch is replaced, never reopen the link on the whole model.
          this.view = step.value.startViewId;
          this.copy = step.value;
          this.upTo = upTo;
          return step.value;
        }
        if (performance.now() - since < TURN_MS) continue;
        await turn();
        if (round !== this.round) return await this.made();
        since = performance.now();
      }
    } finally {
      if (round === this.round) this.making = null;
    }
  }

  private updated(copy: PlayCopy, head: ModelState, ids: readonly string[]): ReturnType<typeof updatePlayCopy> {
    try {
      return updatePlayCopy(copy, head, ids);
    } catch (err) {
      console.error("[bim-sync] couldn't follow an edit in the guests' copy; making a new one", { err });
      return null;
    }
  }

  private async follow(): Promise<void> {
    this.timer = undefined;
    const { round, copy } = this;
    if (this.following || !copy) {
      // Nothing to follow yet, or still at the last ones: these wait their turn.
      if (this.touched.size > 0 && (this.following || this.making)) this.follows([]);
      return;
    }
    if (this.touched.size > CHANGE_IDS) return this.restart();
    this.following = true;
    const ids = [...this.touched];
    const upTo = this.edits;
    this.touched.clear();
    try {
      const head = await this.port.head();
      if (round !== this.round) return;
      const next = this.updated(copy, head, ids);
      if (!next) return this.restart();
      this.copy = next.copy;
      this.upTo = upTo;
      const { packed } = this;
      const { put, removed } = next.change;
      if (put.length === 0 && removed.length === 0) {
        if (packed?.current) packed.upTo = upTo;
        return;
      }
      const text = message({ type: "play_change", revision: head.revision, put, removed });
      if (text.length > CHANGE_CHARS) return this.restart();
      if (packed) {
        packed.current = false;
        packed.since.push(text);
        packed.sinceChars += text.length;
        if (packed.done || packed.sinceChars > KEPT_CHARS) this.packed = null;
      }
      this.port.changed(text);
    } catch (err) {
      if (round !== this.round) return;
      console.error("[bim-sync] couldn't follow an edit in the guests' copy; trying again", { err });
      this.follows(ids, TRY_AGAIN_MS);
    } finally {
      this.following = false;
      this.wakeAll();
      if (this.touched.size > 0) this.follows([]);
    }
  }
}

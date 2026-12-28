import { asRevision, type Actor, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { z } from "zod";
import { meetingServerMessageSchema, MEETINGS_FEATURE, type MeetingAct, type MeetingServerMessage } from "../meetings/protocol";
import { presenceSchema, type Presence } from "../protocol";
import { clientProtocol, peerHas, protocolSchema, type Protocol } from "../protocol-version";
import type { GuestClientMessage, PlayCopyText } from "./protocol";

const HEARTBEAT_MS = 15_000;

// The envelope is checked and the elements are not, as for a whole model anywhere: the server made them from its own.
const element = z.custom<BimElement>((value) => typeof value === "object" && value !== null && "id" in value && "kind" in value);
const copyText: z.ZodType<PlayCopyText> = z.looseObject({
  startViewId: z.string().nullable(),
  model: z.custom<ModelState>((value) => z.looseObject({ modelId: z.string(), revision: z.number(), elements: z.record(z.string(), element), connections: z.array(z.unknown()), settings: z.looseObject({}) }).safeParse(value).success),
});
const fromServer = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("guest_welcome"), actor: z.looseObject({ id: z.string(), kind: z.literal("human"), name: z.string() }), protocol: protocolSchema }),
  z.looseObject({ type: z.literal("play_copy"), revision: z.number(), index: z.int().nonnegative(), count: z.int().positive().max(10_000), data: z.string() }),
  z.looseObject({ type: z.literal("play_change"), revision: z.number(), put: z.array(element), removed: z.array(z.string()) }),
  z.looseObject({ type: z.literal("presence"), connectionId: z.string(), presence: z.unknown(), guest: z.boolean().optional() }),
  z.looseObject({ type: z.literal("left"), connectionId: z.string() }),
  z.looseObject({ type: z.literal("guest_link"), endsInMs: z.number().nonnegative() }),
  z.looseObject({ type: z.literal("denied"), reason: z.string() }),
  z.looseObject({ type: z.literal("unavailable"), message: z.string() }),
]);

export interface GuestClientEvents {
  /** In, under this name. The building follows. */
  onWelcome(me: Actor): void;
  /** The building, and each time it changes. The view is the one to start in. */
  onModel(model: ModelState, startViewId: string | null): void;
  onPresence(connectionId: string, presence: Presence | null, guest?: boolean): void;
  onMeeting(message: MeetingServerMessage): void;
  /** How much of the building has arrived, 0 to 1. */
  onArriving?(share: number): void;
  /** When the link that let them in ends, by this browser's clock. */
  onLinkEnds?(at: number): void;
  onProblem(message: string): void;
  /** Out, and coming back with the same session won't help. */
  onOut(reason: string): void;
}

async function unpacked(pieces: readonly string[]): Promise<PlayCopyText> {
  const bytes = pieces.map((piece) => Uint8Array.from(atob(piece), (c) => c.charCodeAt(0)));
  const text = await new Response(new Blob(bytes).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  return copyText.parse(JSON.parse(text));
}

/** The building again, after a dropped line: a thing nobody changed stays the same object, so it isn't drawn again. */
function kept(before: ModelState["elements"] | undefined, now: ModelState["elements"]): ModelState["elements"] {
  if (!before) return now;
  const elements: Record<string, BimElement> = {};
  for (const [id, el] of Object.entries(now)) {
    const had = before[id];
    elements[id] = had && had !== el && had.version === el.version && JSON.stringify(had) === JSON.stringify(el) ? had : el;
  }
  return elements;
}

/**
 * Someone's side of a line that a guest link opened (`GuestRoom` is the other
 * side). It has no edits to send and none to undo: the building, the walk and
 * the meeting.
 */
export class GuestClient {
  private actor: Actor = { id: "guest", kind: "human", name: "Guest" };
  private protocol: Protocol | undefined;
  private pieces: string[] = [];
  private model: ModelState | null = null;
  private shown: ModelState | null = null;
  private startViewId: string | null = null;
  /** The building is unpacked off to the side, so what changes in it waits its turn. */
  private work: Promise<void> = Promise.resolve();
  private waiting = 0;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private over = false;

  constructor(private readonly send: (text: string) => boolean, private readonly events: GuestClientEvents) {}

  /** The line opened. */
  connected(): void {
    clearInterval(this.heartbeat);
    this.say({ type: "hello", actor: this.actor, lastRevision: -1, protocol: clientProtocol([MEETINGS_FEATURE]) });
    this.heartbeat = setInterval(() => this.say({ type: "heartbeat", lastRevision: this.model?.revision ?? 0 }), HEARTBEAT_MS);
  }

  /** The line dropped. What was on its way is lost, and the next line sends the building again. */
  disconnected(): void {
    clearInterval(this.heartbeat);
    this.pieces = [];
  }

  receive(raw: string): void {
    if (this.over) return;
    let json: unknown;
    try { json = JSON.parse(raw); }
    catch { return; }
    const meeting = meetingServerMessageSchema.safeParse(json);
    if (meeting.success) return this.events.onMeeting(meeting.data);
    // Anything else is for a newer page than this one.
    const read = fromServer.safeParse(json);
    if (!read.success) return;
    const message = read.data;
    switch (message.type) {
      case "guest_welcome":
        this.actor = { id: message.actor.id, kind: "human", name: message.actor.name };
        this.protocol = message.protocol;
        return this.events.onWelcome(this.actor);
      case "play_copy": {
        if (message.index === 0) this.pieces = [];
        this.pieces.push(message.data);
        this.events.onArriving?.(this.pieces.length / message.count);
        if (this.pieces.length < message.count) return;
        const pieces = this.pieces;
        this.pieces = [];
        return this.next(async () => {
          const { model, startViewId } = await unpacked(pieces);
          this.startViewId = startViewId;
          this.model = model;
        });
      }
      case "play_change":
        return this.next(() => {
          if (!this.model) return;
          const elements = { ...this.model.elements };
          for (const id of message.removed) delete elements[id];
          for (const el of message.put) elements[el.id] = el;
          this.model = { ...this.model, revision: asRevision(message.revision), elements };
        });
      case "presence": {
        const presence = presenceSchema.safeParse(message.presence);
        if (presence.success) this.events.onPresence(message.connectionId, presence.data, message.guest === true);
        return;
      }
      case "left":
        return this.events.onPresence(message.connectionId, null);
      case "guest_link":
        return this.events.onLinkEnds?.(Date.now() + message.endsInMs);
      case "unavailable":
        return this.events.onProblem(message.message);
      case "denied":
        this.dispose();
        return this.events.onOut(message.reason);
    }
  }

  private next(work: () => void | Promise<void>): void {
    this.waiting += 1;
    this.work = this.work.then(async () => {
      try {
        if (!this.over) await work();
      } catch (err) {
        console.error("[guest] the building could not be read", err);
        this.events.onProblem("The building couldn't be opened. Reload the page to try again.");
      } finally {
        this.waiting -= 1;
      }
      // A copy comes with the changes made since. Shown before those, something deleted would be back for a moment.
      if (this.over || this.waiting > 0 || !this.model || this.model === this.shown) return;
      this.model = this.shown = { ...this.model, elements: kept(this.shown?.elements, this.model.elements) };
      this.events.onModel(this.shown, this.startViewId);
    });
  }

  publishPresence(activity: Presence["activity"]): void {
    this.say({ type: "presence", presence: { actor: this.actor, activity } });
  }

  servesMeetings(): boolean {
    return peerHas(this.protocol, MEETINGS_FEATURE);
  }

  meet(act: MeetingAct): boolean {
    return this.servesMeetings() && this.say({ type: "meeting", act });
  }

  /** The server decides what of a meeting a guest may do. Its list isn't loaded here: it would bring every command along. */
  private say(message: GuestClientMessage | { readonly type: "meeting"; readonly act: MeetingAct }): boolean {
    return !this.over && this.send(JSON.stringify(message));
  }

  dispose(): void {
    this.over = true;
    clearInterval(this.heartbeat);
  }
}

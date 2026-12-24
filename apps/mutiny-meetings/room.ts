import { randomUUID } from "node:crypto";
import { z } from "zod";
import { bannerSchema, defaultBanner } from "./banner-schema.ts";
import { readPose, stageReach } from "./pose.ts";

// Each room lives in one process. The invite, host key and connection tickets
// are independent capabilities. Neither a display name nor a slot grants access.
const roomLifetime = 2 * 60 * 60 * 1000;
const maxRooms = 64;
const maxPeople = 8;
const label = (limit: number) =>
  z
    .string()
    .trim()
    .max(limit)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u);
// Only carry known signaling fields to another browser. The sender is
// supplied by the server after validating the connection ticket.
const generation = z.int().nonnegative().optional();
const signal = z.object({
  to: z.uuid(),
  data: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("chat"),
      text: z.string().trim().min(1).max(300),
      messageId: z.uuid().optional(),
    }),
    z.object({ type: z.literal("retry"), generation }),
    z.object({ type: z.literal("offer"), generation, sdp: z.string().max(18_400) }),
    z.object({ type: z.literal("answer"), generation, sdp: z.string().max(18_400) }),
    z.object({
      type: z.literal("ice"),
      generation,
      candidate: z.object({
        candidate: z.string().max(2048),
        sdpMid: z.string().max(128).nullish(),
        sdpMLineIndex: z.int().nonnegative().nullish(),
        usernameFragment: z.string().max(256).nullish(),
      }),
    }),
  ]),
});
const invite = { room: z.uuid() };
const session = { ...invite, id: z.uuid(), ticket: z.uuid() };
const command = z.discriminatedUnion("action", [
  z.looseObject({ action: z.literal("create"), banner: bannerSchema.optional() }),
  z.looseObject({ action: z.literal("info"), ...invite }),
  z.looseObject({ action: z.literal("join"), ...invite, host: z.uuid().nullish(), name: label(40).min(1) }),
  z.looseObject({ action: z.literal("leave"), ...session }),
  z.looseObject({
    action: z.literal("stage"),
    ...session,
    host: z.uuid().nullish(),
    stage: z.enum(["project", "lobby", "studio", "end"]),
  }),
  z.looseObject({
    action: z.literal("sync"),
    ...session,
    signals: z.array(signal).max(12),
    ack: z.int().nonnegative(),
    muted: z.boolean().default(true),
    stage: z.string().max(100),
    // Flying outside the shared pose bounds must not disconnect a participant.
    pose: z.unknown(),
  }),
]);

type Person = {
  id: string;
  ticket: string;
  slot: number;
  isHost: boolean;
  name: string;
  pose: ReturnType<typeof readPose>;
  muted: boolean;
  seen: number;
  chatSent: Map<string, number[]>;
};
type Signal = {
  id: number;
  sender: string;
  recipient: string;
  sent: number;
  bytes: number;
  payload: z.infer<typeof signal>["data"];
};
type Room = {
  host: string;
  banner: z.infer<typeof bannerSchema>;
  stage: string;
  expires: number;
  timer: NodeJS.Timeout;
  people: Person[];
  signals: Signal[];
  sequence: number;
};

export class MeetingError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function expired() {
  return new MeetingError(410, "The room is closed or your session has expired.");
}

function move(room: Room, stage: string) {
  room.stage = stage;
  for (const person of room.people) person.pose = null;
}

function prune(room: Room, now: number, remove?: string) {
  room.people = room.people.filter((person) => person.id !== remove && now - person.seen < 45_000);
  const active = new Set(room.people.map((person) => person.id));
  for (const person of room.people) {
    for (const id of person.chatSent.keys()) if (!active.has(id)) person.chatSent.delete(id);
  }
  room.signals = room.signals.filter(
    (s) => now - s.sent < 30_000 && active.has(s.sender) && active.has(s.recipient),
  );
  // A shared file lives only on the presenter's device.
  if (room.stage.startsWith("project:") && !active.has(room.stage.split(":")[1] ?? "")) move(room, "lobby");
}

function sync(
  room: Room,
  me: Person,
  input: Extract<z.infer<typeof command>, { action: "sync" }>,
  now: number,
) {
  const pending = room.signals.filter((s) => s.recipient !== me.id || s.id > input.ack);
  const outgoing = pending.filter((s) => s.sender === me.id && s.payload.type !== "chat");
  const chatSent = new Map(me.chatSent);
  let count = outgoing.length;
  let bytes = outgoing.reduce((total, s) => total + s.bytes, 0);
  let chatSkipped = false;
  // Allocate IDs to negotiation packets first. Preserve relative order within
  // each stream and never reorder an existing queue (acks are cumulative).
  const batch = [
    ...input.signals.filter((s) => s.data.type !== "chat"),
    ...input.signals.filter((s) => s.data.type === "chat"),
  ];
  for (const { to, data } of batch) {
    if (to === me.id || !room.people.some((p) => p.id === to)) {
      if (data.type === "chat") chatSkipped = true;
      continue;
    }
    const size = Buffer.byteLength(JSON.stringify(data));
    if (data.type === "chat") {
      // Chat is best effort. A full room can put at most 7 × 3 chats in one
      // inbox, leaving space for WebRTC negotiation in every 24-packet poll.
      const recent = (chatSent.get(to) ?? []).filter((time) => now - time < 2_000);
      const waiting = pending.filter(
        (s) => s.sender === me.id && s.recipient === to && s.payload.type === "chat",
      );
      if (
        data.messageId &&
        waiting.some((s) => s.payload.type === "chat" && s.payload.messageId === data.messageId)
      )
        continue;
      if (waiting.length >= 3 || recent.length >= 4) {
        chatSkipped = true;
        continue;
      }
      chatSent.set(to, [...recent, now]);
    } else {
      bytes += size;
      // Per-sender caps keep one stalled peer from filling the room's entire queue.
      if (++count > 128 || bytes > 131_072)
        throw new MeetingError(429, "Too many pending connection messages.");
    }
    pending.push({
      id: ++room.sequence,
      sender: me.id,
      recipient: to,
      payload: data,
      sent: now,
      bytes: size,
    });
  }
  room.signals = pending;
  me.chatSent = chatSent;
  me.seen = now;
  me.muted = input.muted;
  me.pose = input.stage === room.stage ? readPose(input.pose, stageReach(room.stage)) : null;
  return {
    stage: room.stage,
    ...(chatSkipped && { chatSkipped: true }),
    peers: room.people
      .filter((p) => p.id !== me.id && now - p.seen < 16_000)
      .map(({ id, name, pose, muted }) => ({ id, name, pose, muted })),
    signals: pending
      .filter((s) => s.recipient === me.id)
      .slice(0, 24)
      .map(({ id, sender, payload }) => ({ id, sender, payload })),
  };
}

export function createRooms(clock = Date.now) {
  const rooms = new Map<string, Room>();
  function close(id: string, room: Room) {
    clearTimeout(room.timer);
    rooms.delete(id);
  }

  // Keep each operation synchronous so simultaneous joins cannot take the same slot.
  return (action: string, body: unknown) => {
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new MeetingError(400, "Expected an object.");
    const parsed = command.safeParse({ ...body, action });
    if (!parsed.success) throw new MeetingError(400, "Invalid meeting request.");
    const input = parsed.data;
    const now = clock();
    if (input.action === "create") {
      for (const [id, room] of rooms) if (now >= room.expires) close(id, room);
      if (rooms.size >= maxRooms) throw new MeetingError(503, "All meeting rooms are occupied.");
      const room = randomUUID();
      const host = randomUUID();
      rooms.set(room, {
        host,
        stage: "lobby",
        expires: now + roomLifetime,
        banner: input.banner ?? defaultBanner,
        timer: setTimeout(() => rooms.delete(room), roomLifetime).unref(),
        people: [],
        signals: [],
        sequence: 0,
      });
      return { room, host };
    }

    const room = rooms.get(input.room);
    if (!room) throw expired();
    if (now >= room.expires) {
      close(input.room, room);
      throw expired();
    }
    prune(room, now);
    const info = { banner: room.banner, stage: room.stage };
    if (input.action === "info") return info;
    if (input.action === "join") {
      const isHost = room.host === input.host;
      // Reloading the host tab rotates its ticket and releases its previous slot.
      const previous = isHost && room.people.find((p) => p.isHost);
      if (previous) prune(room, now, previous.id);
      if (room.people.length >= maxPeople) throw new MeetingError(409, "All eight spots are taken.");
      let slot = 0;
      while (room.people.some((p) => p.slot === slot)) slot++;
      const id = randomUUID();
      const ticket = randomUUID();
      room.people.push({
        id,
        ticket,
        slot,
        isHost,
        name: input.name,
        seen: now,
        muted: true,
        pose: null,
        chatSent: new Map(),
      });
      return { id, ticket, slot, isHost, stage: room.stage, banner: room.banner, expires: room.expires };
    }

    const me = room.people.find((p) => p.id === input.id && p.ticket === input.ticket);
    if (!me) throw expired();
    if (input.action === "leave") {
      prune(room, now, me.id);
      return { ok: true };
    }
    if (input.action === "stage") {
      if (!me.isHost || room.host !== input.host)
        throw new MeetingError(403, "Only the host can move or end the meeting.");
      if (input.stage === "end") close(input.room, room);
      else move(room, input.stage === "project" ? "project:" + me.id + ":" + randomUUID() : input.stage);
      return { ok: true, stage: input.stage === "end" ? "end" : room.stage };
    }
    return sync(room, me, input, now);
  };
}

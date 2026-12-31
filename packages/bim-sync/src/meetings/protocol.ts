import { z } from "zod";
import { askActSchemas, askEventSchemas } from "./ask-protocol";

export * from "./ask-protocol";

/** Meetings on the model's own connection: who is in, what they are doing, and the notes two browsers swap to talk directly. */
export const MEETINGS_FEATURE = "presence:meetings";

/**
 * Everyone sends voice straight to everyone else, so each person uploads once per other
 * person. Past eight, a home connection stops keeping up. More people needs a media server in between.
 */
export const MEETING_MAX_PEOPLE = 8;
/** Of those, the most who may be guests, so people with a link never fill the team's own meeting. The rest can still walk. */
export const MEETING_MAX_GUESTS = 6;
export const MEETING_CHAT_CHARS = 500;

const generation = z.int().nonnegative().optional();
/** The largest description a browser sends for one voice and one screen slot (the standalone app's) is about half of this. */
const sdp = z.string().max(18_400);

/** What two browsers exchange to connect. Only these fields are passed on. The standalone app reads the same shapes. */
export const meetingSignalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("retry"), generation }),
  z.object({ type: z.literal("offer"), generation, sdp }),
  z.object({ type: z.literal("answer"), generation, sdp }),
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
]);
export type MeetingSignal = z.infer<typeof meetingSignalSchema>;

/** A member is named by their connection, the same id presence uses for their avatar. */
const member = z.string().min(1).max(200);

// Only the displayed snapshot travels. Limit both row count and magnitude so
// totals, even in the largest allowed card, remain safe integer minor units.
const amount = z.int().min(-10000000000000).max(10000000000000);
export const meetingEstimate = z.strictObject({
  basis: z.enum(["takeoff", "allowances"]),
  currency: z.string().regex(/^[A-Z]{3}$/),
  missing: z.int().nonnegative(), warnings: z.int().nonnegative(),
  rows: z.array(z.strictObject({
    name: z.string().trim().min(1).max(72).regex(/^[^\p{Cc}]+$/u),
    material: amount, labor: amount, other: amount, unsplit: amount,
  })).min(1).max(40),
});
export type MeetingEstimate = z.infer<typeof meetingEstimate>;
const showEstimate = z.object({kind:z.literal("estimate"), estimate:meetingEstimate.nullable()});

export const meetingActSchema = z.discriminatedUnion("kind", [
  /** `start`: begin one when none is on. Without it (coming back after a dropped line), an ended meeting stays ended. */
  z.object({ kind: z.literal("join"), start: z.boolean() }),
  z.object({ kind: z.literal("leave") }),
  z.object({ kind: z.literal("flags"), muted: z.boolean(), talking: z.boolean() }),
  z.object({ kind: z.literal("signal"), to: member, data: meetingSignalSchema }),
  z.object({ kind: z.literal("chat"), text: z.string().trim().min(1).max(MEETING_CHAT_CHARS) }),
  ...askActSchemas,
  // The host's.
  showEstimate,
  z.object({ kind: z.literal("mute"), id: member }),
  z.object({ kind: z.literal("remove"), id: member }),
  /** Everyone comes to where the host stands. Each browser already has the host's position from presence. */
  z.object({ kind: z.literal("gather") }),
  /** Also open to whoever manages the model, in the meeting or not. */
  z.object({ kind: z.literal("end") }),
]);
export type MeetingAct = z.infer<typeof meetingActSchema>;

export const meetingClientMessageSchema = z.object({ type: z.literal("meeting"), act: meetingActSchema });

const personSchema = z.object({
  id: member,
  /** The account, so the same person's other tab reads as the same person. */
  actorId: z.string(),
  /** From the host's sign-in, never what the browser calls itself. */
  name: z.string(),
  /** Let in without an account, so the name is what they typed. */
  guest: z.boolean().optional(),
  muted: z.boolean(),
  talking: z.boolean(),
  /** Names their voice for its encryption. Made fresh each time they join, and never used again. */
  voice: z.string().min(1).max(100),
});
export type MeetingPerson = z.infer<typeof personSchema>;

/**
 * The key every voice key in this meeting is derived from (packages/bim-meetings/src/voice-cipher.ts).
 * A new one, with the next number, each time somebody leaves, so nobody who is out can hear what follows.
 */
const meetingKeySchema = z.object({ epoch: z.int().positive(), key: z.base64().length(44) });
export type MeetingKey = z.infer<typeof meetingKeySchema>;

const meetingEventSchema = z.discriminatedUnion("kind", [
  /** Everything a new arrival needs, in one message. */
  z.object({ kind: z.literal("state"), you: member, host: member, startedAt: z.number(), people: z.array(personSchema), canEnd: z.boolean(),
    /** Absent where this server has voice turned off. Everything else in the meeting works the same. */
    voiceKey: meetingKeySchema.optional() }),
  z.object({ kind: z.literal("key"), voiceKey: meetingKeySchema }),
  /** Someone new, or changed. `was` is their connection on the tab they moved from. */
  z.object({ kind: z.literal("person"), person: personSchema, was: member.optional() }),
  z.object({ kind: z.literal("gone"), id: member }),
  z.object({ kind: z.literal("host"), id: member }),
  z.object({ kind: z.literal("signal"), from: member, data: meetingSignalSchema }),
  z.object({ kind: z.literal("chat"), from: member, text: z.string() }),
  ...askEventSchemas,
  showEstimate,
  /** The host turned this person's microphone off. */
  z.object({ kind: z.literal("muted") }),
  z.object({ kind: z.literal("gather"), to: member }),
  /** You are out. An open string: a newer server may have another reason. */
  z.object({ kind: z.literal("over"), reason: z.string() }),
  z.object({ kind: z.literal("refused"), act: z.string(), message: z.string() }),
]);
export type MeetingEvent = z.infer<typeof meetingEventSchema>;
export type MeetingOver = "left" | "ended" | "removed" | "moved" | "access";

/** To everyone with the model open: how many are in (0: none on). */
const meetingStatusSchema = z.object({ type: z.literal("meeting_status"), people: z.int().nonnegative() });
export const meetingServerMessageSchema = z.discriminatedUnion("type", [
  meetingStatusSchema,
  z.object({ type: z.literal("meeting"), event: meetingEventSchema }),
]);
export type MeetingServerMessage = z.infer<typeof meetingServerMessageSchema>;

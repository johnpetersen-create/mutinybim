import { commandRequestSchema } from "@permitzip/bim-kernel";
import { z } from "zod";
import { ASK_WAIT_MAX_MS, type AskPlace } from "./ask-protocol";

/** What an assistant and the server say about its person's requests. Kept apart, so a page that only meets doesn't load every command. */
const requestId = z.string().min(1).max(200);

/** From an assistant, about the person it acts for. */
export const askClientMessageSchemas = [
  /** Hear what they asked. Answered at once when there is something, else when they ask or the wait is over. */
  z.object({ type: z.literal("asks_listen"), requestId, waitMs: z.int().min(0).max(ASK_WAIT_MAX_MS) }),
  z.object({ type: z.literal("ask_report"), requestId,
    /** The request. Without it, the one that `result` was brought for. */
    id: z.string().min(1).max(100).optional(),
    /** stopped: its person said no to what it brought. */
    state: z.enum(["working", "ready", "stopped"]), change: z.string().max(200).optional(),
    /** What names the one result it brought, so an approval of another is never shown beside it. */
    result: z.string().min(1).max(200).optional(),
    /** With "ready": the command an approval would save. It is worked out here without being saved, so everyone in the meeting can see it. */
    command: commandRequestSchema.shape.command.optional() }),
  /** The app now waits for the person to approve that result, at this address. */
  z.object({ type: z.literal("ask_approval"), requestId, result: z.string().min(1).max(200), at: z.string().min(1).max(600) }),
] as const;
export type AskClientMessage = z.infer<(typeof askClientMessageSchemas)[number]>;
export type AskReport = Omit<Extract<AskClientMessage, { type: "ask_report" }>, "type" | "requestId" | "id">;

export type AskApproval = Omit<Extract<AskClientMessage, { type: "ask_approval" }>, "type" | "requestId">;

/** A request as the person's own assistant gets it. */
export interface HeardAsk {
  readonly id: string;
  readonly text: string;
  readonly place?: AskPlace;
  readonly askedAt: number;
  /** It was handed out before, so an answer may have been lost on the way. */
  readonly again?: true;
}

/** What a listening call came back with. `replaced`: a newer call is listening for them now, so this one is over. */
export interface HeardAsks {
  readonly asks: readonly HeardAsk[];
  readonly replaced: boolean;
}

export type AskServerMessage =
  | { readonly type: "asks_heard"; readonly requestId: string; readonly asks: readonly HeardAsk[]; readonly replaced?: true }
  /** `open` false: the person took the request back or asked for something else. */
  | { readonly type: "ask_reported"; readonly requestId: string; readonly open: boolean };

export const ASK_SERVER_TYPES: readonly AskServerMessage["type"][] = ["asks_heard", "ask_reported"];

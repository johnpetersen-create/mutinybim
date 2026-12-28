import { z } from "zod";
import { readAnswer } from "@permitzip/bim-editor/contracts/read-answer";
import { bannerSchema } from "../banner-schema.ts";
import { poseSchema } from "../pose.ts";

const ok = z.looseObject({ ok: z.literal(true) });
const stage = z.string().max(100);
const responses = {
  config: z.looseObject({ requireCode: z.boolean() }),
  create: z.looseObject({ room: z.uuid(), host: z.uuid() }),
  info: z.looseObject({ banner: bannerSchema, stage }),
  join: z.looseObject({
    id: z.uuid(),
    ticket: z.uuid(),
    slot: z.int().min(0).max(7),
    isHost: z.boolean(),
    stage,
    banner: bannerSchema,
    iceServers: z.array(z.looseObject({ urls: z.union([z.string(), z.array(z.string())]) })),
  }),
  sync: z.looseObject({
    stage,
    peers: z.array(
      z.looseObject({ id: z.uuid(), name: z.string(), muted: z.boolean(), pose: poseSchema.nullable().catch(null) }),
    ),
    chatSkipped: z.boolean().optional(),
    signals: z.array(
      z.looseObject({
        id: z.int(),
        sender: z.uuid(),
        payload: z.union([
          z.looseObject({
            type: z.literal("chat"),
            text: z.string().max(300),
            messageId: z.uuid().optional(),
          }),
          z.looseObject({
            type: z.enum(["offer", "answer", "ice", "retry"]),
            generation: z.int().nonnegative().optional(),
          }),
        ]),
      }),
    ),
  }),
  stage: ok,
  leave: ok,
};

export async function api(action, data, keepalive = false) {
  const response = await fetch("/api/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    keepalive,
    signal: AbortSignal.timeout(9500),
  });
  try {
    return await readAnswer(response, responses[action], action + " the meeting");
  } catch (error) {
    throw Object.assign(error, { status: response.status });
  }
}

// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { guestName, walkKey } from "./walk-contract";

const minute = z.number().int().min(0).max(1440);
const period = z
  .object({ day: z.number().int().min(0).max(6), from: minute, to: minute })
  .refine((p) => p.from < p.to, "End time must follow start time.");
export const schedule = z.object({
  zone: z
    .string()
    .max(80)
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }),
  hours: z.array(period).min(1).max(28),
  off: z.array(z.iso.date()).max(366),
  minutes: z.number().int().min(5).max(240),
  interval: z.number().int().min(5).max(240),
  before: minute,
  after: minute,
  notice: z.number().int().min(0).max(43200),
  days: z.number().int().min(1).max(90),
  limit: z.number().int().min(1).max(100),
});
export type Schedule = z.infer<typeof schedule>;
export const defaults: Schedule = {
  zone: "America/New_York",
  hours: [1, 2, 3, 4, 5].map((day) => ({ day, from: 540, to: 1020 })),
  off: [],
  minutes: 30,
  interval: 30,
  before: 0,
  after: 0,
  notice: 120,
  days: 30,
  limit: 12,
};
export const brand = z.object({
  name: z.string().trim().max(80),
  accent: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .or(z.literal("")),
  picture: z
    .string()
    .max(190000)
    .regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/)
    .or(z.literal("")),
});
export const blankBrand = { name: "", accent: "", picture: "" };
const team = z.union([z.literal(""), z.uuid()]);
const model = z
  .string()
  .max(180)
  .regex(/^[a-z0-9-]+(?:~[A-Za-z0-9_-]{1,64})?$/);
const title = z
  .string()
  .trim()
  .min(1)
  .max(90)
  .regex(/^[^\p{Cc}]+$/u);
export const slide = z.object({
  image: z
    .string()
    .max(600000)
    .regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/),
  label: z.enum(["AI concept", "Rendering", "Photograph"]),
  caption: z.string().trim().max(100),
});
export const slides = z.array(slide).min(1).max(3);
export type Slide = z.infer<typeof slide>;
export const presentation = z.object({
  album: z.uuid().optional(),
  model: z.enum(["none", "wireframe", "tour"]),
});
export type Presentation = z.infer<typeof presentation>;
// A caller sets a ceiling and declares what's ready. Nothing here evaluates a
// sales lead, requests generation, or promotes a link when more data appears.
export function planPresentation(
  ceiling: Presentation["model"],
  ready: Presentation["model"],
  album?: string,
): Presentation {
  const model =
    ceiling === "none" || ready === "none" ? "none" : ceiling === "tour" && ready === "tour" ? "tour" : "wireframe";
  return { model, ...(album ? { album } : {}) };
}
export const bookingAsk = z.discriminatedUnion("action", [
  z.object({ action: z.literal("settings"), team, model: model.optional() }),
  z.object({ action: z.literal("album"), model, slides }),
  z.object({ action: z.literal("pictures"), key: walkKey }),
  z.object({ action: z.literal("present"), id: z.uuid(), presentation }),
  z.object({ action: z.literal("save"), team, brand, schedule: schedule.nullable() }),
  z.object({ action: z.literal("disconnect") }),
  z.object({ action: z.literal("connect") }),
  z.object({
    action: z.literal("create"),
    team,
    model,
    title,
    preview: z.boolean(),
    presentation: presentation.optional(),
    duration: z.number().int().min(5).max(240).nullable(),
  }),
  z.object({ action: z.literal("revoke"), id: z.uuid() }),
  z.object({ action: z.literal("info"), key: walkKey }),
  z.object({ action: z.literal("slots"), key: walkKey, week: z.number().int().min(0).max(13) }),
  z.object({
    action: z.literal("reserve"),
    key: walkKey,
    time: z.number().int().positive(),
    name: guestName,
    email: z.email().max(254),
  }),
  z.object({ action: z.literal("lobby"), key: walkKey }),
  z.object({ action: z.literal("start"), key: walkKey }),
  z.object({ action: z.literal("join"), key: walkKey, name: guestName }),
  z.object({ action: z.literal("scene"), key: walkKey, digest: z.string().max(200).optional() }),
]);
export const settingsAnswer = z.looseObject({
  project: z.string().optional(),
  brand,
  schedule: schedule.nullable(),
  connected: z.boolean(),
  configured: z.boolean(),
  groups: z.array(z.looseObject({ id: z.string(), name: z.string(), admin: z.boolean() })),
  links: z.array(z.looseObject({ id: z.string(), model: z.string(), title: z.string(), expires: z.number() })),
});
export const publicInfo = z.looseObject({
  brand,
  title,
  project: z.string(),
  zone: z.string(),
  minutes: z.number(),
  days: z.number(),
  revision: z.number().nullable(),
  gallery: z.string().nullable().optional(),
  wireframe: z.boolean().optional(),
});
export const lobbyInfo = publicInfo.extend({
  start: z.number(),
  end: z.number(),
  host: z.string().nullable(),
  direct: z.boolean(),
});
export const slotAnswer = z.looseObject({ times: z.array(z.number()), from: z.number(), to: z.number() });

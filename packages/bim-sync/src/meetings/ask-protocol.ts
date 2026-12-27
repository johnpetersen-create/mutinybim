import { z } from "zod";

/** Asking your own assistant for a change from inside a meeting, and hearing how it goes. */
export const ASKS_FEATURE = "presence:asks";
export const ASK_CHARS = 500;
/** The longest one listening call is held. Assistants give up on a call after a minute. */
export const ASK_WAIT_MAX_MS = 50_000;

const mm = z.number().finite().min(-1e9).max(1e9);
const spot = z.object({ x: mm, y: mm, z: mm });

/** Where the person was when they asked. For their assistant only: nobody else in the meeting is sent it. */
export const askPlaceSchema = z.object({
  /** Where they stand, and what they look at, in the model's own millimetres. */
  at: spot,
  toward: spot.optional(),
  level: z.string().max(200).optional(),
  /** The elements they look at, nearest first. */
  facing: z.array(z.string().min(1).max(200)).max(8),
});
export type AskPlace = z.infer<typeof askPlaceSchema>;

export const askActSchemas = [
  /** One open request each: asking again replaces it. */
  z.object({ kind: z.literal("ask"), text: z.string().trim().min(1).max(ASK_CHARS), place: askPlaceSchema.optional() }),
  z.object({ kind: z.literal("withdraw") }),
] as const;

/** One person's request, as the others in the meeting see it. */
const askSchema = z.object({
  id: z.string(),
  /** Who asked, by the connection the meeting knows them by. */
  from: z.string(),
  /** What they asked, and what the change is called. */
  text: z.string().optional(),
  change: z.string().optional(),
  /** Where its person approves it, once the app waits for that. Sent to them only. It opens nothing by itself: the app checks who is signed in. */
  approval: z.string().optional(),
  /**
   * waiting: no assistant has it yet. working: theirs does. ready: it has a change to approve.
   * stopped: it was given the request twice and came back without a change, or its person said no to it. An open list.
   */
  state: z.string(),
});
export type MeetingAsk = z.infer<typeof askSchema>;

/** The most of one change that is sent to be drawn. More than this is told by its name and count. */
export const ASK_DRAWN_ELEMENTS = 2_000;
export const ASK_DRAWN_CHARS = 2_000_000;

/**
 * An element's own kind says what the rest of it holds, and drawing it reads that. The model's own types stay out of
 * here: a page that only meets reads these messages too, and knows nothing of buildings.
 */
export interface DrawnElement { readonly id: string; readonly kind: string }
const drawnElement = z.looseObject({ id: z.string(), kind: z.string() });

/** What a ready change would do, as this person may see it. Nothing of it is saved. */
const askChangeSchema = z.object({
  kind: z.literal("ask_change"),
  id: z.string(),
  /** How many elements change. */
  count: z.int().nonnegative(),
  /** Those elements as they would be, and the ids of the ones that would go. Null when there is too much to draw, or, with a count of 0, nothing that can be shown. */
  drawn: z.object({
    elements: z.custom<readonly DrawnElement[]>((list) => drawnElement.array().safeParse(list).success),
    removed: z.array(z.string()),
  }).nullable(),
});
export type AskChange = Omit<z.infer<typeof askChangeSchema>, "kind">;

export const askEventSchemas = [
  /** Every open request of the people in the meeting, each time one changes. */
  z.object({ kind: z.literal("asks"), asks: z.array(askSchema) }),
  askChangeSchema,
] as const;

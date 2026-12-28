import { z } from "zod";

/** The link's key and a guest's session: 256 random bits each. */
export const walkKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const guestName = z.string().trim().min(1).max(40).regex(/^[^\p{Cc}\p{Cf}]+$/u);

/** Named first in a guest's `Sec-WebSocket-Protocol`, with their session after it. The server answers with this alone, so the session is never sent back. */
export const GUEST_LINE = "mutinybim-guest";
/** The line closed for good: the link ended, or this guest was taken out. */
export const GUEST_CLOSED = 4410;

/** What a guest's page asks for one mesh file with. */
export const shapeAsked = z.strictObject({ session: walkKey, digest: z.string().max(200) });

/** What a guest's page asks for the people to walk as with. Without an id: who there are. With `file`: the file that one is drawn from. */
export const personAsked = z.strictObject({ session: walkKey, id: z.string().min(1).max(200).optional(), file: z.boolean().optional() });

export const joined = z.looseObject({ session: walkKey, expires: z.number() });
export const linkStatus = z.looseObject({
  active: z.looseObject({
    expires: z.number(),
    /** False: it lets nobody else in. Whoever is in stays. */
    open: z.boolean(),
    guests: z.number(),
    leftOut: z.looseObject({ kinds: z.record(z.string(), z.number()), fileParts: z.number(), pictures: z.number(), sounds: z.number(), lamps: z.number() }),
    linkedModels: z.number().optional(),
    /** No relay here: people who talk can see each other's internet address. */
    direct: z.boolean().optional(),
    key: walkKey.optional(),
  }).nullable(),
});
export type LinkStatus = NonNullable<z.infer<typeof linkStatus>["active"]>;

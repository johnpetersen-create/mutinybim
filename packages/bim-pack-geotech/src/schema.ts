import { z } from "zod";
import { LOG_UNITS, STOP_REASONS, type BoringCollar, type BoringLog, type StopReason } from "./log";

/** Printed as it reads: nothing invisible in it, so two names that look the same are the same. */
const words = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u, "can't hold line breaks or invisible characters");
const unit = z.enum(LOG_UNITS);
const length = z.number().finite().min(-1_000_000).max(1_000_000);

/** The longest name a log can have. */
export const MAX_LOG_NAME = 120;

/** `rest` is what a field not named here may hold: nothing in a command, anything in a stored log. */
type Rest = z.ZodNever | z.ZodUnknown;
const collarShape = (rest: Rest) => {
  const object = <T extends z.ZodRawShape>(shape: T) => z.object(shape).catchall(rest);
  return object({
    elevation: length,
    unit,
    datum: words(120),
    conversion: object({ to: words(120), add: length, unit, source: words(400) }).optional(),
  });
};
/** A collar a person gives for a hole whose file has none that can be used. */
export const collarSchema: z.ZodType<BoringCollar> = collarShape(z.never());

const logShape = (rest: Rest, reason: z.ZodType<StopReason>): z.ZodType<BoringLog> => {
  const object = <T extends z.ZodRawShape>(shape: T) => z.object(shape).catchall(rest);
  return object({
    name: words(MAX_LOG_NAME),
    tiltDeg: z.number().finite(),
    collar: collarShape(rest),
    depthUnit: unit,
    totalDepth: length,
    layers: z.array(object({ top: length, bottom: length, description: words(2000), code: words(60).optional() })).max(2000),
    samples: z.array(object({ id: words(120), type: words(120).optional(), top: length, bottom: length.optional(), result: words(400).optional() })).max(5000),
    water: z.array(object({ depth: length.nullable(), date: words(40), method: words(400), note: words(400).optional() })).max(5000),
    stopped: object({ reason, note: words(400).optional() }),
    source: object({ document: words(400), page: words(60).optional(), loggedBy: words(120).optional() }),
  });
};

/** The strict shape of a log in a command. What its numbers may say is `boringLogProblems`. */
export const boringLogSchema = logShape(z.never(), z.enum(STOP_REASONS));

/** A log already in a model. A newer version may have added fields, or another reason a hole stopped, and it still reads. */
export const storedLogSchema = logShape(z.unknown(), words(60) as z.ZodType<StopReason>);

import { z } from "zod";

/** What a text value stands for in this field, or the text itself when the field takes text or can't read it. */
function fromText(field: z.core.$ZodType, value: unknown): unknown {
  if (typeof value !== "string" || z.safeParse(field, value).success) return value;
  let read: unknown;
  try {
    read = JSON.parse(value);
  } catch {
    // Not a value: the field's own refusal names the problem.
    return value;
  }
  // Only the exact text of a boolean or a number: "true", never " true" or "1e0".
  if (typeof read !== "object" && String(read) !== value) return value;
  return z.safeParse(field, read).success ? read : value;
}

/**
 * The input of a tool that takes a preview's `apply_with.args`. An assistant
 * keeps the tool form it read when it connected. After a deploy adds a field to
 * those arguments, its client sends a value the form doesn't name as text
 * ("true", "3", "[…]"). Every field here reads that text as its own type before
 * the handler, and so before anything checks, hashes or keys the arguments.
 * The published form is unchanged.
 */
export function acceptingText<Shape extends z.ZodRawShape>(shape: Shape): Shape {
  const read: z.ZodRawShape = Object.fromEntries(Object.entries(shape).map(([name, field]) => [name, z.preprocess((value) => fromText(field, value), field)]));
  // SAFETY: each field still gives its own schema's output. Only the text it also takes is new.
  return read as Shape;
}

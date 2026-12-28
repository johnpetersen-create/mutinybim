import { z } from "zod";
import { isRegisteredDiscipline } from "../disciplines/registry";
import type { Discipline } from "../types";

/**
 * How a guest's copy names what it sends. Nothing is sent because nobody
 * thought to leave it out: a record's fields are either decided one by one
 * (`Decided`), or are the ones its own schema names (`namedOnly`).
 */

/** Every field of a record, and whether it is sent. A field added to `T` doesn't compile here until somebody decides about it. */
export type Decided<T> = { readonly [K in keyof Required<T>]: boolean };

/** The fields decided to be sent, where they are there. */
export function sentOf<T extends object>(from: T, fields: Decided<T>): T {
  const out: Partial<T> = {};
  for (const key in fields) if (fields[key] && from[key] !== undefined) out[key] = from[key];
  return out as T;
}

/** A discipline somebody made up for the project is drawn like any general one. */
export const playDiscipline = (own: Discipline | undefined): Discipline => (own !== undefined && isRegisteredDiscipline(own) ? own : "general");

/** Only what `schema` names, all the way down. Undefined when it isn't that shape at all. */
export function namedOnly(schema: unknown, value: unknown): unknown {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodReadonly) return value === null ? value : namedOnly(schema.unwrap(), value);
  if (schema instanceof z.ZodUnion) {
    const own = schema.options.find((option) => option instanceof z.ZodType && option.safeParse(value).success);
    return own && namedOnly(own, value);
  }
  if (typeof value !== "object" || value === null) return value;
  if (schema instanceof z.ZodArray) return Array.isArray(value) ? value.map((v) => namedOnly(schema.element, v)).filter((v) => v !== undefined) : undefined;
  if (schema instanceof z.ZodTuple) return Array.isArray(value) ? schema.def.items.map((item, i) => namedOnly(item, value[i])) : undefined;
  if (schema instanceof z.ZodRecord) return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, namedOnly(schema.valueType, v)]));
  // A schema that says "any JSON" here has named all of it (a mover's own settings). The play copy's test lists where they do.
  if (!(schema instanceof z.ZodObject)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema.shape)) {
    const own: unknown = Reflect.get(value, key);
    const named = own === undefined ? undefined : namedOnly(field, own);
    if (named !== undefined) out[key] = named;
  }
  return out;
}

/** A picture or mesh that travels inside the record, or one every copy of the app has. Any other is a file or an address, and a guest is never sent to either. */
export const travels = (uri: string): boolean => uri.startsWith("data:") || uri.startsWith("preset:");

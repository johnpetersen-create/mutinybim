import { z } from "zod";
import { asRevision, readModelSettings, type ModelState } from "./types";

const record = (value: unknown): boolean => typeof value === "object" && value !== null && !Array.isArray(value);

/** A whole model from outside: only its envelope is checked. The records stay as they are, including fields from newer peers. */
export const modelEnvelopeSchema: z.ZodType<ModelState> = z.looseObject({
  modelId: z.string(),
  revision: z.number().int().nonnegative().transform(asRevision),
  elements: z.custom<ModelState["elements"]>(record),
  connections: z.custom<ModelState["connections"]>(Array.isArray),
  settings: z.preprocess((value) => {
    if (typeof value !== "string") return value;
    // Older snapshots stored settings as a second JSON string.
    try {
      return readModelSettings(value);
    } catch {
      return undefined; // Report the settings field with the snapshot source below.
    }
  }, z.custom<ModelState["settings"]>(record)),
});

export function readModelSnapshot(text: string, source: string): ModelState {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error(`Cannot read ${source}. The snapshot is not valid JSON.`, { cause });
  }
  const result = modelEnvelopeSchema.safeParse(value);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0] ?? "model data";
    throw new Error(`Cannot read ${source}. Check the snapshot's ${String(field)}.`);
  }
  return result.data;
}

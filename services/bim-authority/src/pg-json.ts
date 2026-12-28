import { writeModelSettings, type ModelSettings } from "@permitzip/bim-kernel";
import type postgres from "postgres";

/** Convert our own data to plain JSONB, dropping undefined fields and applying toJSON.
 * Without a reviver, parsing the text we just wrote can only produce JSON values. */
export function toJson(value: unknown): postgres.JSONValue {
  const parse: (text: string) => postgres.JSONValue = JSON.parse;
  return parse(JSON.stringify(value));
}

/** Model settings as JSONB, in their stored shape (#2418): add-on pins flat with the fields they kept, keys from a newer release kept. */
export function settingsJson(settings: ModelSettings): postgres.JSONValue {
  return toJson(writeModelSettings(settings));
}

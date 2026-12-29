import { catalogElementId, catalogKey, catalogRecords } from "@permitzip/bim-kernel";
import { BUILTIN_PIPE_TYPES, type PipeTypeEntry } from "./pipe-types";
import { DEFAULT_PLUMBING_SETTINGS_ENTRY, PLUMBING_SETTINGS_NAME, type PlumbingSettingsEntry } from "./plumbing-settings";
import type { BimElement, ModelState, PipeSlopeRead } from "@permitzip/bim-kernel";

/** Reading the plumbing records in the project's catalog. */

export interface PipeTypeRecord {
  readonly entry: PipeTypeEntry;
  /** Saved in this project (otherwise one of the firm's built-in types). */
  readonly saved: boolean;
  /** A saved record that replaces a built-in type of the same name. */
  readonly overridesBuiltin: boolean;
}

/** Every pipe type the project can use: its own records, then the built-in types it hasn't replaced, by name. */
export function projectPipeTypes(model: Pick<ModelState, "elements">): readonly PipeTypeRecord[] {
  const saved = catalogRecords(model, "pipe_type").map((r) => r.entry);
  const savedKeys = new Set(saved.map((e) => catalogKey(e.name)));
  const builtinKeys = new Set(BUILTIN_PIPE_TYPES.map((e) => catalogKey(e.name)));
  const out: PipeTypeRecord[] = [
    ...saved.map((entry) => ({ entry, saved: true, overridesBuiltin: builtinKeys.has(catalogKey(entry.name)) })),
    ...BUILTIN_PIPE_TYPES.filter((e) => !savedKeys.has(catalogKey(e.name))).map((entry) => ({ entry, saved: false, overridesBuiltin: false })),
  ];
  return out.sort((a, b) => a.entry.name.localeCompare(b.entry.name));
}

export function pipeTypeOf(model: Pick<ModelState, "elements">, name: string): PipeTypeEntry | null {
  const key = catalogKey(name);
  return projectPipeTypes(model).find((r) => catalogKey(r.entry.name) === key)?.entry ?? null;
}

/** A partial read may include this specific record without the rest of the catalog. */
export function savedPlumbingSettings(elements: Readonly<Record<string, BimElement>> | PipeSlopeRead): PlumbingSettingsEntry | undefined {
  const id = catalogElementId("plumbing_settings", PLUMBING_SETTINGS_NAME);
  const el = typeof elements === "function" ? elements(id) : elements[id];
  return el?.kind === "service_catalog" && el.entry.type === "plumbing_settings" ? el.entry : undefined;
}

/** The project's plumbing settings record, or the defaults (auto-sizing off) when none is saved. */
export function projectPlumbingSettings(elements: Readonly<Record<string, BimElement>> | PipeSlopeRead): PlumbingSettingsEntry {
  return savedPlumbingSettings(elements) ?? DEFAULT_PLUMBING_SETTINGS_ENTRY;
}

/** Settings to change: absent keeps the saved value, null removes it. */
export type PlumbingSettingsPatch = {
  readonly [K in Exclude<keyof PlumbingSettingsEntry, "type" | "name" | "sizingMode">]?: PlumbingSettingsEntry[K] | null;
} & { readonly sizingMode?: PlumbingSettingsEntry["sizingMode"] };

/**
 * The project's plumbing settings with `patch` applied. Saving replaces the whole record, so this starts from
 * the current one. Listing the fields to keep would lose each one added later.
 */
export function patchPlumbingSettings(current: PlumbingSettingsEntry, patch: PlumbingSettingsPatch): PlumbingSettingsEntry {
  const changes = Object.entries(patch).filter(([, value]) => value !== undefined);
  const next = { ...current, ...Object.fromEntries(changes) };
  return Object.fromEntries(Object.entries(next).filter(([, value]) => value !== null)) as PlumbingSettingsEntry;
}

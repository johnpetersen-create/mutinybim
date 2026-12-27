import { valuesTypeOf } from "../fields/pack-parameters";
import { DRIVE_USE_ID } from "../part-model/drive";
import type { FieldDef, FieldProvider } from "../registry/types";
import type { BimElement, ModelState, ParamValue } from "../types";
import type { Usable } from "./usable";

/**
 * What one element, or every element of its type, changes about how it is
 * used: ordinary values, written with `set_element_values` like any other.
 * An element's own value wins over its type's.
 *
 * The list is short and closed. Something that needs states of its own is a
 * part with interactions, not more keys here.
 */

type Elements = ModelState["elements"];

interface UseSetting {
  readonly label: string;
  readonly valueType: "boolean" | "text" | "quantity";
  /** The largest number, or the most characters. */
  readonly max: number;
  readonly description: string;
}

export const USE_SETTINGS = {
  "use.by_hand": { label: "Used by hand", valueType: "boolean", max: 0, description: "No: a person walking can't use it, though a signal still can." },
  "use.name": { label: "Name when used", valueType: "text", max: 80, description: "What it is called beside the use key." },
  "use.seconds": { label: "Time to move", valueType: "quantity", max: 60, description: "How long it takes to open, shut or throw in a walk." },
  "use.return_after_seconds": { label: "Goes back after", valueType: "quantity", max: 600, description: "It goes back by itself, this long after it is used." },
  "use.sends": { label: "Sends signal", valueType: "text", max: 80, description: "Using it also works everything that answers this signal." },
  "use.rides": { label: "Goes along", valueType: "boolean", max: 0, description: "No: it stays put when what it is on moves." },
  "use.rides_on": { label: "Goes along with", valueType: "text", max: 200, description: "The id of the element it moves with, in place of the one it is put on." },
  "use.rides_piece": { label: "Goes with piece", valueType: "text", max: 48, description: "The moving piece all of it goes with, in place of the one it sits on." },
  "use.follows": { label: "Follows", valueType: "text", max: 260, description: "It runs only while this does: an element's id, or one thing people use on it as id#use, or id#number for a numbered position." },
  "use.hears": { label: "Answers signal", valueType: "text", max: 80, description: "It moves when something that sends this signal is used." },
} as const satisfies Readonly<Record<string, UseSetting>>;
export type UseSettingKey = keyof typeof USE_SETTINGS;

export const USE_SETTING_PREFIX = "use.";

function settingOf(key: string): UseSetting | undefined {
  return Object.hasOwn(USE_SETTINGS, key) ? (USE_SETTINGS as Readonly<Record<string, UseSetting>>)[key] : undefined;
}

/** Why this isn't a value a use setting can have, saying what to write instead; null when it is. */
export function useSettingValueProblem(key: string, value: ParamValue): string | null {
  const setting = settingOf(key);
  if (!setting) return `${key} isn't a setting for how something is used. The settings are ${Object.keys(USE_SETTINGS).join(", ")}`;
  const { label, valueType, max } = setting;
  if (valueType === "boolean") return typeof value === "boolean" ? null : `${label} (${key}) is true or false`;
  if (valueType === "quantity") return typeof value === "number" && value >= 0 && value <= max ? null : `${label} (${key}) is a number of seconds from 0 to ${max}`;
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? null : `${label} (${key}) is text of 1 to ${max} characters; clear it with null`;
}

/** The settings that tie an element to something else: what it goes along with, and what it follows. They need nothing to use on the element itself. */
export function isTieSetting(key: string): boolean {
  return key === "use.rides" || key.startsWith("use.rides_") || key === "use.follows";
}

/** The first problem with the `use.*` values among these; null when there is none. */
export function useSettingsProblem(values: Readonly<Record<string, unknown>> | undefined): string | null {
  for (const [key, value] of Object.entries(values ?? {})) {
    if (!key.startsWith(USE_SETTING_PREFIX) || value === null) continue;
    const why = typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? useSettingValueProblem(key, value) : `${key} is text, a number, or true or false`;
    if (why) return why;
  }
  return null;
}

function settingsOn(record: BimElement | undefined, into: Map<string, ParamValue>): void {
  const values: unknown = record && "values" in record ? record.values : undefined;
  if (typeof values !== "object" || values === null) return;
  for (const [key, value] of Object.entries(values)) {
    if (!key.startsWith(USE_SETTING_PREFIX)) continue;
    // A newer version's setting, or one saved before a limit changed, is left alone rather than half read.
    if ((typeof value === "string" || typeof value === "number" || typeof value === "boolean") && useSettingValueProblem(key, value) === null) into.set(key, value);
  }
}

/** The one use the settings speak about, getting on something to drive aside; undefined when an element has none or several. */
export function settableUse(uses: readonly Usable[]): Usable | undefined {
  const able = uses.filter((u) => (u.trigger === "use" || u.trigger === "signal") && u.id !== DRIVE_USE_ID);
  return able.length === 1 ? able[0] : undefined;
}

/** What a part's own values, and its type's, say about going along with something else (ride.ts). */
export function rideSettings(el: BimElement, elements: Elements): { readonly rides?: boolean; readonly on?: string; readonly piece?: string } {
  const set = new Map<string, ParamValue>();
  settingsOn(valuesTypeOf(el, elements), set);
  settingsOn(el, set);
  const [rides, on, piece] = [set.get("use.rides"), set.get("use.rides_on"), set.get("use.rides_piece")];
  return {
    ...(typeof rides === "boolean" ? { rides } : {}),
    ...(typeof on === "string" ? { on: on.trim() } : {}),
    ...(typeof piece === "string" ? { piece: piece.trim() } : {}),
  };
}

/** What an element's own values, or its type's, say it follows. */
export function followsSetting(el: BimElement, elements: Elements): string | undefined {
  const set = new Map<string, ParamValue>();
  settingsOn(valuesTypeOf(el, elements), set);
  settingsOn(el, set);
  const follows = set.get("use.follows");
  return typeof follows === "string" ? follows.trim() : undefined;
}

/** `uses` as the element's own values, and its type's, change them. The same list when they change nothing. */
export function withUseSettings(uses: readonly Usable[], el: BimElement, elements: Elements): readonly Usable[] {
  const use = settableUse(uses);
  if (!use) return uses;
  const set = new Map<string, ParamValue>();
  settingsOn(valuesTypeOf(el, elements), set);
  settingsOn(el, set);
  if (set.size === 0) return uses;
  const text = (key: UseSettingKey) => { const v = set.get(key); return typeof v === "string" ? v.trim() : undefined; };
  const seconds = (key: UseSettingKey) => { const v = set.get(key); return typeof v === "number" ? v : undefined; };
  const [name, moves, returns, sends, hears] = [text("use.name"), seconds("use.seconds"), seconds("use.return_after_seconds"), text("use.sends"), text("use.hears")];
  const changed: Usable = {
    ...use,
    ...(set.get("use.by_hand") === false ? { trigger: "signal" } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(moves !== undefined ? { seconds: moves } : {}),
    ...(returns !== undefined && use.states ? { returnAfterSeconds: returns } : {}),
    ...(sends !== undefined ? { link: sends } : {}),
    ...(hears !== undefined ? { hears } : {}),
  };
  return uses.map((u) => (u === use ? changed : u));
}

/** The settings as fields a schedule, a tag and the inspector read, on these classes. */
export function useFieldProvider(classes: readonly string[]): FieldProvider {
  return {
    id: "use",
    fields: Object.entries(USE_SETTINGS).map(([key, { label, valueType, max, description }]): Omit<FieldDef, "source"> => ({
      path: key,
      key,
      label,
      classes,
      valueType,
      ...(valueType === "quantity" ? { kind: "time", unit: "s", storedUnit: "s", aggregation: "none" } : {}),
      ...(valueType === "text" ? { maxLength: max } : {}),
      group: "Walk",
      description,
      binding: "instance",
      deps: { elementKinds: ["element_type"] },
      writer: { kind: "command", command: "set_element_values", argument: key },
      read: (el, ctx) => {
        const set = new Map<string, ParamValue>();
        settingsOn(valuesTypeOf(el, ctx.elements), set);
        settingsOn(el, set);
        return set.get(key) ?? null;
      },
    })),
  };
}

/** Shared readers for the rules: the door, its name, its hardware set, its operation and its handing. */
import { catalogElementId, catalogEntryOf, elementTypeValue, fieldProviderRegistry, type BimElement, type CatalogEntryType, type Opening } from "@permitzip/bim-kernel";
import type { RuleContext } from "@permitzip/bim-pack/runtime";
import { HARDWARE_SET_SCHEMA, savedSetId, type HardwareSetEntry } from "./hardware-sets";
import { HARDWARE_SET_KEY, HARDWARE_SET_TYPE } from "./ids";
import { quoted } from "./text";

type Elements = Readonly<Record<string, BimElement>>;
export type Door = Opening & { readonly openingType: "door" };

export function doorOf(el: BimElement): Door | null {
  return el.kind === "opening" && el.openingType === "door" ? (el as Door) : null;
}

const MARK_MAX = 40;

/**
 * The door as a message names it: its mark, cut to the 40 characters a command allows (batch 10: a longer mark stored
 * by hand pushed the outcome past the message cap), or lint's name for it.
 */
export function doorName(ctx: Pick<RuleContext, "name">, el: Door): string {
  return quoted(el.mark.trim(), MARK_MAX) || ctx.name(el.id);
}

/**
 * Batch 13 (P5 F1): the element ids a finding about this door and a saved record names: the door, and the record's
 * element when it is saved. A finding's id is its rule plus these sorted ids, so it changes when the door moves to
 * another record or the record is renamed, and an acceptance of one record never covers another.
 */
export function withRecord(elements: Elements, door: BimElement, type: CatalogEntryType, id: string): string[] {
  const rec = catalogElementId(type, id);
  return elements[rec] ? [door.id, rec] : [door.id];
}

export type SetState =
  | { readonly s: "unset" }
  | { readonly s: "not_text"; readonly raw: string }
  | { readonly s: "dangling"; readonly id: string }
  | { readonly s: "padded"; readonly raw: string }
  /** Batch 10: a set is saved under the same key, spelled differently (letter case or inner spaces). */
  | { readonly s: "spelled"; readonly raw: string; readonly savedAs: string }
  | { readonly s: "unreadable"; readonly id: string }
  | { readonly s: "ok"; readonly id: string; readonly entry: HardwareSetEntry };

/**
 * The hardware set a door names, read from the instance only and exactly as stored, as the parameter's reader (and
 * so the door schedule) shows it. Review fix: a value with spaces at its ends no longer resolves after trimming,
 * which made lint pass a door whose schedule cell named no saved set. Batch 10: nor does another letter case or run
 * of inner spaces; the door's text must be the set's id exactly.
 */
export function resolveSet(elements: Elements, door: BimElement): SetState {
  const v = door.kind === "opening" ? door.values?.[HARDWARE_SET_KEY] : undefined;
  if (v === undefined || v === null) return { s: "unset" };
  if (typeof v !== "string") return { s: "not_text", raw: String(v) };
  if (v.trim() === "") return { s: "unset" };
  if (v !== v.trim()) return { s: "padded", raw: v };
  const id = v;
  const stored = catalogEntryOf(elements, HARDWARE_SET_TYPE, id);
  if (!stored) return { s: "dangling", id };
  // Batch 10: the kernel files "hw-1" and "HW-1" under one key; the door must spell the id as saved.
  const savedAs = savedSetId(elements, id);
  if (savedAs !== null && savedAs !== v) return { s: "spelled", raw: v, savedAs };
  const parsed = HARDWARE_SET_SCHEMA.safeParse(stored);
  return parsed.success ? { s: "ok", id: parsed.data.id, entry: parsed.data } : { s: "unreadable", id };
}

/**
 * The IFC 4.3 door operations that are two leaves (bim-ifc schema-ifc4x3.ts, IfcDoorTypeOperationEnum), including the
 * three the Architecture add-on's choice list leaves out but a door may still carry: DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_LEFT
 * / _RIGHT and DOUBLE_DOOR_LIFTING_VERTICAL. Batch 14 (Dot's batch 13 check, F4): listed by name. The prefix alone gave
 * any made-up DOUBLE_DOOR_ name a pair verdict; such a name now says the leaf checks can't run.
 */
const PAIRS = new Set(["DOUBLE_DOOR_SINGLE_SWING", "DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_LEFT", "DOUBLE_DOOR_SINGLE_SWING_OPPOSITE_RIGHT", "DOUBLE_DOOR_DOUBLE_SWING", "DOUBLE_DOOR_SLIDING", "DOUBLE_DOOR_FOLDING", "DOUBLE_DOOR_LIFTING_VERTICAL"]);
const isPair = (op: string): boolean => PAIRS.has(op);
const SINGLES = new Set(["SINGLE_SWING_LEFT", "SINGLE_SWING_RIGHT", "DOUBLE_SWING_LEFT", "DOUBLE_SWING_RIGHT", "SLIDING_TO_LEFT", "SLIDING_TO_RIGHT", "FOLDING_TO_LEFT", "FOLDING_TO_RIGHT", "SWING_FIXED_LEFT", "SWING_FIXED_RIGHT"]);
export const OPERATION_KEY = "architecture.door_operation";

export interface DoorOperation {
  readonly op: string | null;
  /**
   * Batch 13 (P5 F4): "unreadable" is a stored operation that isn't text (a number, a flag, a list); it used to read
   * as no operation, so as a single leaf. "not_checked" is text that doesn't say how many leaves the door has.
   */
  readonly leaves: "pair" | "single" | "not_checked" | "unreadable";
  /** The stored value as text, when it is unreadable. */
  readonly raw?: string;
}

/** The door's stored operation; a door with none (absent, null or blank) draws as a single swing, so it is a single leaf. */
export function doorOperation(elements: Elements, door: BimElement): DoorOperation {
  const v = elementTypeValue(elements, door, OPERATION_KEY);
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return { op: null, leaves: "single" };
  if (typeof v !== "string") return { op: null, leaves: "unreadable", raw: typeof v === "object" ? JSON.stringify(v) : String(v) };
  const op = v.trim().toUpperCase();
  if (isPair(op)) return { op, leaves: "pair" };
  if (SINGLES.has(op)) return { op, leaves: "single" };
  return { op, leaves: "not_checked" };
}

export type HandingState =
  | { readonly s: "ok"; readonly handing: string }
  | { readonly s: "none" }
  | { readonly s: "error" }
  /**
   * The stored handing can't be read: it isn't text (a number, a flag, an object), or it is text that is no handing
   * (not LH, RH, LHR or RHR). `raw` is the stored value as text. The check can't run on it, so it never passes.
   */
  | { readonly s: "unreadable"; readonly raw: string };

type HandingReader = (elements: Elements, door: BimElement) => unknown;

const architectureHanding: HandingReader = (elements, door) => fieldProviderRegistry().field("arch.door", "handing")?.read?.(door, { elements });

export const HANDING_KEY = "architecture.door_handing";
const HANDINGS = new Set(["LH", "RH", "LHR", "RHR"]);

/**
 * The door's resolved handing, as the schedule's HANDING column shows it. Review fix: a reader that throws is an
 * error of its own, not "no handing", so the finding doesn't tell the drafter to fill in data that is there.
 * A stored handing that isn't text, or is text that is no handing, is unreadable. Neither is replaced by the handing
 * the door's operation gives: that is used only when the door stores no handing at all.
 */
export function readHanding(elements: Elements, door: BimElement, read: HandingReader = architectureHanding): HandingState {
  const stored = elementTypeValue(elements, door, HANDING_KEY);
  if (stored !== undefined && stored !== null && typeof stored !== "string") return { s: "unreadable", raw: typeof stored === "object" ? JSON.stringify(stored) : String(stored) };
  let v: unknown;
  try {
    v = read(elements, door);
  } catch {
    // not skipped: the hardware and swing rules report a door whose handing failed
    return { s: "error" };
  }
  if (typeof v !== "string" || v.trim() === "") return { s: "none" };
  const handing = v.trim().toUpperCase();
  return HANDINGS.has(handing) ? { s: "ok", handing } : { s: "unreadable", raw: handing };
}

/** The door's resolved handing, or null when it has none or it can't be read. */
export function doorHanding(elements: Elements, door: BimElement): string | null {
  const h = readHanding(elements, door);
  return h.s === "ok" ? h.handing : null;
}

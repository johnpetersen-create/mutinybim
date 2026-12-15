/**
 * 0.10.0 (#358): one small shape for a closure's rating label and its door-schedule cells, so a door that rolls,
 * slides or swings is read the same way. The rating comes from the same reader the rating rule uses (`ratingState`),
 * and the cells are keyed by the door hardware schedule's own column ids. Any door, hinged or rolling, is already in
 * that one schedule (it lists every door) and is checked by that one rating rule; this shape only says so in one place.
 * It reads only; it adds no rule and no stored field. The cells are this add-on's reading, not the schedule's own
 * rendering: the rating cell is the rating rule's reading of the value, in the rating kind's words.
 *
 * Today the shape lives in this add-on. Whether it belongs in the add-on contract, so another door add-on can fill
 * it, is a question for the maintainer (see the README).
 */
import type { BimElement } from "@permitzip/bim-kernel";
import { type DoorOperation, doorOf, doorOperation } from "./door-facts";
import { EGRESS_DOOR_KEY, HARDWARE_SET_KEY } from "./ids";
import { fireResistanceRow, ratingState } from "./ratings";
import { hoursText, quoted } from "./text";

type Elements = Readonly<Record<string, BimElement>>;

/**
 * How a closure moves, read from the door's operation. A door with no operation draws as a single swing, so it is
 * "hinged". "other" covers revolving, lifting, folding and text it can't tell. Review (#994): "unreadable" is an
 * operation stored as something other than text (a number, a flag); the operation and exit checks leave it unchecked,
 * so it is never taken for a swing.
 */
export const CLOSURE_KINDS = ["hinged", "rolling", "sliding", "other", "unreadable"] as const;
export type ClosureKind = (typeof CLOSURE_KINDS)[number];

/** The closure's rating label, as the rating rule reads it. */
export type ClosureRating =
  | { readonly s: "rated"; readonly hours: number; readonly text: string }
  /** `marked` is a written "not rated" value (NR, 0), kept apart from a blank (idea 229). */
  | { readonly s: "unrated"; readonly marked?: string }
  | { readonly s: "unreadable"; readonly raw: string }
  /** No "fire_resistance" rating kind is loaded, so no rating can be read. */
  | { readonly s: "not_read" };

/** The door hardware schedule's column ids this shape fills (schedules.ts), so every closure lands in that schedule. */
export const CLOSURE_SCHEDULE_COLUMNS = ["mark", "fire_rating", "swing", HARDWARE_SET_KEY, EGRESS_DOOR_KEY] as const;
export type ClosureScheduleColumn = (typeof CLOSURE_SCHEDULE_COLUMNS)[number];

export interface ClosureRatingLabel {
  readonly elementId: string;
  readonly closure: ClosureKind;
  /** The stored operation, upper case; null when the door has none or it isn't text (closure "unreadable"). */
  readonly operation: string | null;
  /** The wall it sits in, whose rating the rating rule reads against the table. */
  readonly hostId: string;
  readonly rating: ClosureRating;
  /** The values this closure gives the door hardware schedule's columns, keyed by column id. */
  readonly schedule: Readonly<Record<ClosureScheduleColumn, string>>;
}

function closureOf(op: DoorOperation): ClosureKind {
  if (op.leaves === "unreadable") return "unreadable";
  if (op.op === "ROLLINGUP") return "rolling";
  // Only classify names recognized by doorOperation's exact single/pair lists.
  if (op.leaves === "not_checked") return "other";
  if (op.op === null || /SWING/.test(op.op)) return "hinged";
  if (/SLIDING/.test(op.op)) return "sliding";
  return "other";
}

const text = (v: unknown): string => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));

/** The closure's rating label and schedule cells; null for an element that isn't a door. */
export function closureLabelOf(elements: Elements, el: BimElement): ClosureRatingLabel | null {
  const door = doorOf(el);
  if (!door) return null;
  const operation = doorOperation(elements, door);
  const op = operation.op;
  const row = fireResistanceRow();
  const rs = ratingState(elements, door);
  // A rated state always comes with its rating kind row; with no row there is nothing to read the rating against.
  const rating: ClosureRating =
    rs.s === "rated" ? (row ? { s: "rated", hours: rs.hours, text: hoursText(row, rs.hours) } : { s: "not_read" })
      : rs.s === "unrated" ? (rs.marked ? { s: "unrated", marked: rs.marked.raw } : { s: "unrated" })
        : rs.s === "missing" ? { s: "not_read" } : { s: "unreadable", raw: quoted(rs.raw) };
  const ratingCell = rating.s === "rated" ? rating.text : rating.s === "unrated" ? (rating.marked ?? "") : rating.s === "unreadable" ? `unreadable (${rating.raw})` : "";
  return {
    elementId: door.id,
    closure: closureOf(operation),
    operation: op,
    hostId: door.hostId,
    rating,
    schedule: { mark: door.mark, fire_rating: ratingCell, swing: operation.leaves === "unreadable" ? `unreadable (${quoted(operation.raw ?? "")})` : (op ?? ""), [HARDWARE_SET_KEY]: text(door.values?.[HARDWARE_SET_KEY]), [EGRESS_DOOR_KEY]: text(door.values?.[EGRESS_DOOR_KEY]) },
  };
}

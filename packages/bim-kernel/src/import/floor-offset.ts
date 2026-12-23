import { formatter, PROFILE_METRIC_MM } from "@permitzip/bim-units";
import { lengthText, type UnitSystem } from "../display-units";
import type { Level } from "../types";
import type { ImportStorey } from "./types";

/**
 * The report note for a file whose floors all sit one distance from the
 * heights the file states for them, as when it places its whole site below
 * zero. The import keeps the placed heights, so it lines up with the linked
 * model; the note says how far off the stated heights that is and how to read
 * them instead. It only reports: no level or object moves.
 */

/** Stated and placed heights this close are the same height: a file may round its stated heights to the centimetre. */
const SAME_HEIGHT_MM = 10;
/** A storey this far or more from the level it matched gets a report note: what stands on it sits off that level. */
export const LEVEL_OFFSET_NOTE_MM = 1;

/** To the millimetre, in metres: what a linked model's position is typed in, whatever units the project shows; no digit grouping, so it can be typed as shown. */
const METRES = formatter("length", { ...PROFILE_METRIC_MM, thousands: "" }, { unit: "m", precision: { kind: "decimals", digits: 3 }, trimZeros: true });
const metresText = (mm: number): string => METRES(mm / 1000);

/** The middle of values that agree within the tolerance; null when they don't, or there are none. */
function shared(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  // Rounding leaves two centimetre heights that agree a hair over the tolerance apart.
  return hi - lo <= SAME_HEIGHT_MM + 1e-6 ? (lo + hi) / 2 : null;
}

/** The note, and the storeys (by source id) whose own level is at the stated height already, so the move the note suggests brings them to it. */
export interface FloorOffset {
  readonly note: string;
  readonly settledByMove: readonly string[];
}

/** What the project had before this import. */
export interface FloorsBefore {
  /** The level it had for a storey whatever its height: by the storey it came from, or by name. */
  readonly kept: (storey: ImportStorey) => Level | undefined;
  /** Whether a floor at this height, mm, lands on a level an earlier import made. */
  readonly onImportedLevel: (elevationMm: number) => boolean;
  /** Whether anything stands on its levels, drawn there or imported. Reads the whole model, so it is asked only when the note needs it. */
  readonly placed: () => boolean;
}

/**
 * The note, or null when there is nothing to say: no storey states a height,
 * only one of several does, those that do disagree, or the floors are at their
 * stated heights, whether the file puts them there or the linked model was
 * moved to.
 *
 * A level the project already had for a storey, by the storey it came from or
 * by name, stays put when the linked model moves, so unless it is where the
 * move would bring the floor the note doesn't suggest the move. Nor does it
 * when more of the other floors are on levels earlier imports made now than
 * would be after the move: the file lines up with those imports as it is.
 * Whatever else the project holds, drawn or imported, may or may not line up
 * with this file, which can't be told from here, so the note says when not to
 * move.
 */
export function floorOffsetNote(storeys: readonly ImportStorey[], before: FloorsBefore, units: UnitSystem): FloorOffset | null {
  const stating = storeys.flatMap((storey) => (storey.stated ? [{ storey, stated: storey.stated }] : []));
  // One height among several storeys has nothing to agree with, and is as likely one nobody filled in.
  if (stating.length === 1 && storeys.length > 1) return null;
  // The file's own offset, and where the floors are now that the linked model may have been moved.
  const own = shared(stating.map((s) => s.stated.offsetMm));
  const now = shared(stating.map((s) => s.storey.elevationMm - s.stated.elevationMm));
  if (own === null || now === null || Math.abs(own) <= SAME_HEIGHT_MM || Math.abs(now) <= SAME_HEIGHT_MM) return null;

  const distance = (mm: number) => (units === "metric" ? metresText(Math.abs(mm)) : lengthText(Math.abs(mm), units));
  const side = (mm: number) => `${distance(mm)} ${mm < 0 ? "below" : "above"}`;
  const fact = storeys.length === 1 ? `This file places its floor ${side(own)} the height it states for it`
    : stating.length === storeys.length ? `This file places its floors ${side(own)} the heights it states for them`
    : `This file places the floors it states heights for ${side(own)} those heights`;
  const heights = storeys.length === 1 ? "height" : "heights";
  const inPlace = Math.abs(now - own) <= SAME_HEIGHT_MM;
  const moved = `The linked model has been moved, and what came in is lined up with it, ${side(now)} the stated ${heights}.`;
  // Each storey on a level the project had, and whether the move would bring the floor to that level.
  // One translation applies to every floor. Rounded stated heights can differ from
  // the resulting positions, including at the edge of a level's matching tolerance.
  const translation = Math.sign(now) * Math.round(Math.abs(now));
  const after = (storey: ImportStorey) => storey.elevationMm - translation;
  const had = storeys.flatMap((storey) => {
    const level = before.kept(storey);
    return level ? [{ storey, offset: Math.abs(level.elevationMm - after(storey)) }] : [];
  });
  // The other floors can only match by height: those on an earlier import's levels as the file is, and after the move.
  const others = storeys.filter((storey) => !before.kept(storey));
  const matchNow = others.filter((storey) => before.onImportedLevel(storey.elevationMm)).length;
  const matchAfter = others.filter((storey) => before.onImportedLevel(after(storey))).length;
  const staying = had.filter((h) => h.offset > SAME_HEIGHT_MM).length + (matchNow > matchAfter ? matchNow : 0);
  if (staying > 0) {
    const have = storeys.length === 1 ? "a level for this floor at another height. It stays where it is, so moving the linked model won't make it read the stated height"
      : `levels for ${staying === storeys.length ? "these floors" : "some of these floors"} at other heights. They stay where they are, so moving the linked model won't make them read the stated heights`;
    const where = inPlace ? "What came in is lined up with the linked model." : moved;
    return { note: `${fact}. ${where} This model already has ${have}.`, settledByMove: [] };
  }
  const move = `${now < 0 ? "up" : "down"} ${distance(now)}${units === "metric" ? "" : ` (${metresText(Math.abs(now))})`}`;
  const where = inPlace ? `${storeys.length === 1 ? "It" : "They"} came in lined up with the linked model.` : moved;
  const note = `${fact}. ${where} To read the stated ${heights} instead, leave this import unmerged, move the linked model ${move}, and import it again from Main.`;
  const unless = before.placed()
    ? ` What is already in this model stays where it is. If it lines up with this file now, leave the linked model where it is, or the two will end up ${distance(now)} apart.`
    : "";
  // Only one that lines up now: another linked model may have been moved already.
  const otherLinks = " If you move it, move any other linked model of the same site that lines up with it now by the same amount.";
  return { note: note + unless + otherLinks, settledByMove: had.filter((h) => h.offset < LEVEL_OFFSET_NOTE_MM).map((h) => h.storey.sourceId) };
}

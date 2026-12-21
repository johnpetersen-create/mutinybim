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

/**
 * The note, or null when there is nothing to say: no storey states a height,
 * only one of several does, those that do disagree, or the floors are at their
 * stated heights, whether the file puts them there or the linked model was
 * moved to.
 *
 * `kept` gives the level the project already had that a storey belongs to: by
 * the storey it came from, by name, or by height when an earlier import made
 * it. Such a level, and what is on it, stays put when the linked model moves,
 * so unless it is where the move would bring the floor the note doesn't
 * suggest the move. `imported` is every level earlier imports made: when the
 * file's storeys match none of them the two may still be one building, so the
 * note says those levels stay.
 */
export function floorOffsetNote(storeys: readonly ImportStorey[], kept: (storey: ImportStorey) => Level | undefined, imported: readonly Level[], units: UnitSystem): FloorOffset | null {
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
  const had = storeys.flatMap((storey) => {
    const level = kept(storey);
    return level ? [{ storey, level, settled: Math.abs(level.elevationMm - (storey.stated?.elevationMm ?? storey.elevationMm - now)) <= SAME_HEIGHT_MM }] : [];
  });
  const staying = had.filter((h) => !h.settled).length;
  if (staying > 0) {
    const have = storeys.length === 1 ? "a level for this floor at another height. It stays where it is, so moving the linked model won't make it read the stated height"
      : `levels for ${staying === storeys.length ? "these floors" : "some of these floors"} at other heights. They stay where they are, so moving the linked model won't make them read the stated heights`;
    const where = inPlace ? "What came in is lined up with the linked model." : moved;
    return { note: `${fact}. ${where} This model already has ${have}.`, settledByMove: [] };
  }
  const move = `${now < 0 ? "up" : "down"} ${distance(now)}${units === "metric" ? "" : ` (${metresText(Math.abs(now))})`}`;
  const where = inPlace ? `${storeys.length === 1 ? "It" : "They"} came in lined up with the linked model.` : moved;
  const note = `${fact}. ${where} To read the stated ${heights} instead, leave this import unmerged, move the linked model ${move}, and import it again from Main. Move any other linked model of the same site by the same amount.`;
  const settled = new Set(had.map((h) => h.level.id));
  const left = imported.some((level) => !settled.has(level.id)) ? " Levels an earlier import added stay where they are, with everything on them." : "";
  return { note: note + left, settledByMove: had.map((h) => h.storey.sourceId) };
}

import { refuse, type AuthoredWrite } from "../command-core";
import { lockedRefusal } from "../elements/lock-words";
import { length, round, stationAxisMoved, sub } from "../geometry";
import { JAMB_AT_END_MM, hostLineOf, openingCutOf, openingHoleSpan } from "../hosting/rows";
import { kindRowOf } from "../kinds/rows";
import type { TrackedReader } from "../model";
import { organizationLocksForWrite, organizationLockWords } from "../organization/rules";
import { hostedIds } from "../qto/hosted";
import { asElementId, type BimElement, type ElementId, type Opening } from "../types";
import { slidLines } from "./slid-lines";

/** Ask only about the item itself here. A locked child needs its own motion check and advice below. */
function directLock(elements: Readonly<Record<string, BimElement>>, id: ElementId): string | undefined {
  const lock = organizationLocksForWrite(elements, [id])[0];
  return lockedRefusal(elements[id]) ?? (lock && organizationLockWords(lock));
}

/** A door or window moved toward an end of its wall stops this far short, where the frame still has wall to sit in. */
const FILL_MARGIN_MM = 50;

/**
 * Where a moved opening lands: what was asked for, with the full hole kept inside the wall. A plain opening has no
 * frame, so it can go right up to either end. A door or window stops `FILL_MARGIN_MM` short of an end, unless it was
 * asked to stand exactly at that end or stood nearer already. Centred when both margins cannot fit.
 * `was`: the wall's length before this edit.
 */
export function movedOpeningOffset(o: Opening, elements: Readonly<Record<string, BimElement>>, requested: number, span: number, was: number): number {
  const cut = openingCutOf(o, elements);
  const left = o.width / 2 + cut.start;
  const right = o.width / 2 + cut.end;
  const filled = o.openingType === "door" || o.openingType === "window";
  const most = filled ? Math.min(FILL_MARGIN_MM, (span - left - right) / 2) : Math.min(0, (span - left - right) / 2);
  const margin = (gapNow: number, gapAsked: number): number => (Math.abs(gapAsked) <= JAMB_AT_END_MM ? Math.min(most, 0) : Math.min(most, Math.max(0, gapNow)));
  const atStart = left + margin(o.offset - left, requested - left);
  const atEnd = span - right - margin(was - right - o.offset, span - right - requested);
  return round(Math.max(atStart, Math.min(atEnd, requested)));
}

/** Ends and offsets are stored to 0.001 mm, so a door hard against an end can come out this far past it. */
const ROUNDING_MM = 0.0015;

/** `offset` when it is clear of both ends, or the nearest one that fits when only rounding put it past. */
function clearOfRounding(offset: number, half: number, span: number): number {
  const last = Math.floor((span - half) * 1000) / 1000;
  if (offset < half && half - offset <= ROUNDING_MM) return half;
  return offset > last && offset - last <= ROUNDING_MM ? last : offset;
}

/** An element in a refusal: "Wall w-1". */
export function lineNameOf(el: BimElement): string {
  const label = kindRowOf(el.kind)?.label ?? el.kind.replace(/_/g, " ");
  return `${label.charAt(0).toUpperCase()}${label.slice(1).toLowerCase()} ${el.id}`;
}

/** An opening in a refusal: "door D106". */
export function openingNameOf(o: Opening): string {
  const type = o.openingType.replace(/_/g, " ");
  return o.mark ? `${type} ${o.mark}` : `the ${type}`;
}

/**
 * Doors and windows keep their place in plan when an end of their wall slides
 * along the wall to follow a neighbour (`slidLines`, the rule wall-face parts
 * follow too). Each is stored as a distance from the wall's start, so a start
 * that slid is measured from again. One the end would cut through is refused.
 */
export function keepOpeningsInPlace(
  reader: TrackedReader,
  working: Record<string, BimElement>,
  touched: { add(id: ElementId): unknown },
  authored: AuthoredWrite[],
  followed: readonly ElementId[],
  moved?: ReadonlyMap<string, unknown>,
  requestedOffsets?: ReadonlyMap<ElementId, number>,
): void {
  const base = reader.model.elements;
  const slides = slidLines(base, working, followed, moved);
  if (slides.size === 0) return;
  const lockOn = (id: ElementId): string | null | undefined => (working[id] === base[id] ? null : directLock(base, id));
  // A locked wall refuses the move itself, in `finish`, before anything about its doors.
  if (Array.from(moved?.keys() ?? [], asElementId).some(lockOn)) return;
  /** Where the command already wrote an opening's offset (a door selected with the neighbour): one value stands. */
  let written: Map<ElementId, number> | null = null;
  for (const [hostId, slide] of slides) {
    const host = working[hostId];
    if (!host || lockOn(hostId)) continue;
    for (const id of hostedIds(base, hostId)) {
      reader.get(asElementId(id));
      const o = working[id];
      if (o?.kind !== "opening") continue;
      const what = openingNameOf(o);
      const follows = `${lineNameOf(host)}, whose end follows this move`;
      const advice = `move it less far, move ${what} first, or disjoin the walls`;
      // An extension can make room for a selected door beyond the old end.
      // Recover the requested station before applying the margin to the longer wall.
      const requested = requestedOffsets?.get(o.id);
      const offset = requested !== undefined && slide.span > slide.was
        ? movedOpeningOffset(o, working, requested - slide.shift, slide.span, slide.was)
        : slide.shift === 0 ? o.offset : clearOfRounding(round(o.offset - slide.shift), o.width / 2, slide.span);
      // Only the end that came closer can cut an opening off.
      const cuts = (a: number, b: number): boolean => (slide.shift > 0 && a < -JAMB_AT_END_MM) || (slide.shift === 0 && slide.span < slide.was && b > slide.span + JAMB_AT_END_MM);
      if (slide.flipped || cuts(offset - o.width / 2, offset + o.width / 2)) refuse("invalid_value", `${what} would no longer fit in ${follows}; ${advice}`, [hostId, o.id]);
      const hole = openingHoleSpan(o, working, { offset });
      if (cuts(hole.a, hole.b)) refuse("invalid_value", `The hole around ${what} would run past the end of ${follows}; ${advice}`, [hostId, o.id]);
      if (offset === o.offset) continue;
      working[id] = { ...o, offset };
      const locked = lockOn(o.id);
      if (locked) refuse("locked", `${locked.replace(/\.$/, "")}, or disjoin the walls: ${lineNameOf(host)} follows this move, which changes how far ${what} is from its start`, [o.id, hostId]);
      touched.add(o.id);
      const write: AuthoredWrite = { elementId: o.id, field: "offset", value: offset };
      written ??= new Map(authored.flatMap((a, i) => (a.field === "offset" ? [[a.elementId, i] as const] : [])));
      const at = written.get(o.id);
      if (at === undefined) authored.push(write);
      else authored[at] = write;
    }
  }
}

/**
 * Check the final line, including a wall that turned or translated. Even when
 * an opening keeps its offset, its fill can move and its cut can lose room.
 * A derived position is written after the normal lock check in finish.
 */
export function checkHostedMotion(reader: TrackedReader, working: Record<string, BimElement>, touched: Iterable<ElementId>): void {
  const base = reader.model.elements;
  for (const id of touched) {
    const before = base[id];
    const host = working[id];
    if (!before || !host || before === host) continue;
    const from = hostLineOf(before, base);
    const to = from && hostLineOf(host, working);
    if (!from || !to) continue;
    const oldLine = sub(from.end, from.start);
    const newLine = sub(to.end, to.start);
    const span = length(newLine);
    const shorter = span < length(oldLine);
    const moved = stationAxisMoved(from, to);
    if (!moved && !shorter) continue;
    // Leave a refusal on the wall itself to finish, before checking its openings.
    if (directLock(base, id)) return;
    for (const raw of hostedIds(base, id)) {
      const o = working[raw];
      if (o?.kind !== "opening" || o.hostId !== id) continue;
      reader.get(o.id);
      if (moved && base[raw] === o) {
        const why = directLock(base, o.id);
        if (why) refuse("locked", `Moving ${lineNameOf(host)} would move ${openingNameOf(o)}. ${why}`, [o.id, id]);
      }
      if (shorter && o.offset + o.width / 2 <= span + JAMB_AT_END_MM) {
        const beyond = openingHoleSpan(o, working).b - span;
        if (beyond <= JAMB_AT_END_MM) continue;
        // A slide at the start need not worsen an existing overrun at the far jamb.
        const prior = base[raw];
        const was = prior?.kind === "opening" ? openingHoleSpan(prior, base).b - length(oldLine) : 0;
        if (was > JAMB_AT_END_MM && beyond <= was + ROUNDING_MM) continue;
        refuse("invalid_value", `The hole around ${openingNameOf(o)} would run past the end of ${lineNameOf(host)}; move it less far or move the opening first`, [id, o.id]);
      }
    }
  }
}

import { dot, round, sub, unit } from "../geometry";
import type { BimElement, ElementId, Vec2, Wall, WallCut, WallRecess } from "../types";
import { slidLines, type LineSlide } from "./slid-lines";

type Elements = Readonly<Record<string, BimElement>>;
/** Where a recess starts and stops along its wall. Left out: at that end of the wall. */
type Stretch = Pick<WallRecess, "fromMm" | "toMm">;

export const hasCuts = (el: BimElement | undefined): el is Wall & { readonly cuts: readonly WallCut[] } =>
  el?.kind === "wall" && Array.isArray(el.cuts) && el.cuts.length > 0;

/** A stored recess can hold anything: only one that can be measured is measured again. */
const measurable = (cut: unknown): cut is WallRecess => {
  if (typeof cut !== "object" || cut === null || !("kind" in cut) || cut.kind !== "recess") return false;
  const known = (mm: unknown): boolean => mm === undefined || Number.isFinite(mm);
  return known("fromMm" in cut ? cut.fromMm : undefined) && known("toMm" in cut ? cut.toMm : undefined);
};

const lengthOf = (w: Wall): number => Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y);

function placedAt(cut: WallRecess, { fromMm, toMm }: Stretch): WallRecess {
  if (fromMm === cut.fromMm && toMm === cut.toMm) return cut;
  const { fromMm: _from, toMm: _to, ...rest } = cut;
  return { ...rest, ...(fromMm === undefined ? {} : { fromMm: round(fromMm) }), ...(toMm === undefined ? {} : { toMm: round(toMm) }) };
}

/** On a line that runs the other way the same face is the other side. */
const otherWay = (cut: WallRecess): WallRecess => ({ ...cut, face: cut.face === "left" ? "right" : cut.face === "right" ? "left" : cut.face });

/** Each recess of a wall measured again. */
function remeasured(wall: Wall, measure: (cut: WallRecess) => WallRecess): Wall {
  if (!hasCuts(wall)) return wall;
  const cuts = wall.cuts.map((cut: WallCut) => (measurable(cut) ? measure(cut) : cut));
  return cuts.every((cut, i) => cut === wall.cuts[i]) ? wall : { ...wall, cuts };
}

/** One end was dragged past the other. */
function flipped(cut: WallRecess, { shift, was }: LineSlide): WallRecess {
  if (cut.fromMm === undefined && cut.toMm === undefined) return otherWay(cut);
  // One that ran to the end that moved past stays where it stood: following on, it would take out the whole new wall.
  const startMoved = shift !== 0;
  const from = cut.fromMm ?? (startMoved ? 0 : undefined);
  const to = cut.toMm ?? (startMoved ? undefined : was);
  // The end that stayed is still the same end of the wall.
  if (from === undefined) return otherWay(placedAt(cut, { toMm: shift - (to ?? 0) }));
  if (to === undefined) return otherWay(placedAt(cut, { fromMm: shift - from }));
  return otherWay(placedAt(cut, { fromMm: shift - to, toMm: shift - from }));
}

/**
 * A drag turned the wall. The middle of a recess is measured along the new line. The other side of one that runs to an
 * end of the wall keeps its distance from the end that stayed still, as when the end slides along the line.
 */
function turned(cut: WallRecess, was: Wall, now: Wall): WallRecess {
  const still = (end: "start" | "end"): boolean => was[end].x === now[end].x && was[end].y === now[end].y;
  const longer = lengthOf(now) - lengthOf(was);
  if (cut.fromMm === undefined) return cut.toMm !== undefined && still("end") ? placedAt(cut, { toMm: cut.toMm + longer }) : cut;
  if (cut.toMm === undefined) return still("start") ? cut : placedAt(cut, { fromMm: cut.fromMm + longer });
  const middle = (cut.fromMm + cut.toMm) / 2;
  const old = unit(sub(was.end, was.start));
  const at: Vec2 = { x: was.start.x + old.x * middle, y: was.start.y + old.y * middle };
  const shift = dot(sub(at, now.start), unit(sub(now.end, now.start))) - middle;
  return placedAt(cut, { fromMm: cut.fromMm + shift, toMm: cut.toMm + shift });
}

/**
 * A wall's recesses measured again after its line changed from `was` to `now`.
 *
 * - One end slid along the line (`slide`): they stay in plan, as doors do.
 * - `dragged`, and the wall turned: the middle of each is measured along the new line, as a dragged wall's doors are. One that
 *   runs to an end keeps its other side as far from the end that stayed still.
 * - Anything else: they keep their distance from the start.
 *
 * What is stored is never trimmed: a recess the end passes into is clipped when it is read, so dragging the end back
 * brings all of it back. A side that runs to an end of the wall has no number, so it needs no measuring.
 */
export function recessesOnLine(was: Wall, now: Wall, slide?: LineSlide, dragged = false): Wall {
  if (slide?.flipped) return remeasured(now, (cut) => flipped(cut, slide));
  if (slide) return slide.shift === 0 ? now : remeasured(now, (cut) => placedAt(cut, { fromMm: cut.fromMm === undefined ? undefined : cut.fromMm - slide.shift, toMm: cut.toMm === undefined ? undefined : cut.toMm - slide.shift }));
  return dragged ? remeasured(now, (cut) => turned(cut, was, now)) : now;
}

/** A wall placed on a new line. One whose start and end only traded places keeps its recesses where they stood. */
export function recessesOnPlacement(was: Wall, now: Wall): Wall {
  if (!hasCuts(now)) return now;
  const along = unit(sub(now.end, now.start));
  const old = unit(sub(was.end, was.start));
  // Kept to one side of its line, a swapped wall lands its own thickness away, and ends are rounded. A wall no longer
  // than that can be turned round one end instead, so on a short one the ends have to be nearer.
  const reach = Math.min(was.thickness + 1, lengthOf(was) / 4);
  const near = (p: Vec2, q: Vec2): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= reach;
  if (!near(was.start, now.end) || !near(was.end, now.start)) return now;
  const measured = (s: number): number => dot(sub({ x: was.start.x + old.x * s, y: was.start.y + old.y * s }, now.start), along);
  return remeasured(now, (cut) => otherWay(placedAt(cut, { fromMm: cut.toMm === undefined ? undefined : measured(cut.toMm), toMm: cut.fromMm === undefined ? undefined : measured(cut.fromMm) })));
}

/**
 * Recesses follow the rule doors and wall-face parts follow (`slidLines`) when a wall's end moves. They are part of
 * the wall's own record, which the command writes and authors already, so nothing more is written down here.
 */
export function keepRecessesInPlace(base: Elements, working: Record<string, BimElement>, ids: readonly ElementId[], moved?: ReadonlyMap<string, unknown>, dragged?: ElementId): void {
  const cut = ids.filter((id) => hasCuts(working[id]));
  if (cut.length === 0) return;
  const slides = slidLines(base, working, cut, moved);
  for (const id of cut) {
    const was = base[id];
    const now = working[id];
    if (was?.kind === "wall" && now?.kind === "wall") working[id] = recessesOnLine(was, now, slides.get(id), id === dragged);
  }
}

import { elementsOfKind } from "../store";
import type { BimElement, ElementId, Vec2 } from "../types";
import { DEFAULT_WALKER_BODY } from "../walk/body";
import { boxOf, containsPoint, outlineAreaMm2, spaceOutlines } from "./space-geometry";

/** Where someone entering the model on foot stands, and the way they face. Plan mm; `floorMm` is the floor's elevation. */
export interface WalkStart {
  readonly at: Vec2;
  readonly floorMm: number;
  /** A point further along the longest clear line across the floor from `at`. */
  readonly toward: Vec2;
  /** The room or floor it stands in. */
  readonly elementId: ElementId;
}

export interface WalkStartOptions {
  /** What they were looking at, plan mm. */
  readonly near?: Vec2;
  /** Spreads people who start together over the room: 0 is its middle. */
  readonly place?: number;
  /** Half the width needed for the first steps. Defaults to the standard walker. */
  readonly radiusMm?: number | undefined;
  /** Whether the open view draws an element. Absent: everything is drawn. */
  readonly shown?: (id: ElementId) => boolean;
  /** Whether the open view's crop leaves a place on a floor drawn. Absent: nothing is cropped. */
  readonly drawnAt?: (at: Vec2, floorMm: number) => boolean;
}

/** A floor below grade by no more than this still counts as the ground floor. */
const GROUND_TOLERANCE_MM = 100;
const GRID = 12;
const REFINEMENTS = 5;
const DIRECTIONS = 32;
/** People starting together stand this far apart, and this clear of the walls. */
const APART_MM = 900;
const CLEAR_MM = 400;
const PLACES_TRIED = 256;

type Level = Extract<BimElement, { readonly kind: "level" }>;

interface Floor {
  readonly elementId: ElementId;
  readonly outline: readonly Vec2[];
  readonly floorMm: number;
}

function edgeDistance(outline: readonly Vec2[], p: Vec2): number {
  let best = Infinity;
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length] ?? a;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2));
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  });
  return best;
}

/**
 * The point inside an outline that is furthest from its edges, near enough to stand on: a grid over the
 * outline, then finer grids round the best point. A centroid can fall outside an L-shaped room, or on its corner.
 * `allowed` keeps it to part of the outline.
 */
export function roomiestPoint(outline: readonly Vec2[], allowed: (p: Vec2) => boolean = () => true): Vec2 | null {
  if (outline.length < 3) return null;
  const box = boxOf(outline);
  let stepX = (box.maxX - box.minX) / GRID;
  let stepY = (box.maxY - box.minY) / GRID;
  let best: Vec2 | null = null;
  let score = -Infinity;
  const middle = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  const look = (p: Vec2) => {
    if (!containsPoint(outline, p) || !allowed(p)) return;
    // Down the middle of a long room every point is as clear as the next: prefer the one nearest the center.
    const s = edgeDistance(outline, p) - 0.01 * Math.hypot(p.x - middle.x, p.y - middle.y);
    if (s > score + 1e-6) {
      best = p;
      score = s;
    }
  };
  for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) look({ x: box.minX + (i + 0.5) * stepX, y: box.minY + (j + 0.5) * stepY });
  for (let pass = 0; pass < REFINEMENTS; pass++) {
    const from: Vec2 | null = best;
    if (!from) return null;
    const { x, y }: Vec2 = from;
    stepX /= 2;
    stepY /= 2;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) look({ x: x + i * stepX, y: y + j * stepY });
  }
  return best;
}

/** Look along the longest clear strip from this person's spot. A single ray can graze a corner the shoulders hit. */
function longestView(outline: readonly Vec2[], p: Vec2, radiusMm = DEFAULT_WALKER_BODY.radiusMm): Vec2 {
  // A tight space or crop can leave less room than the body needs. Still find a direction from inside it.
  const radius = Math.min(radiusMm, Math.max(0, edgeDistance(outline, p) - 1e-6));
  let far = 0;
  let toward = { x: p.x, y: p.y + 1000 };
  for (let i = 0; i < DIRECTIONS; i++) {
    const angle = (i * 2 * Math.PI) / DIRECTIONS;
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    let reach = Infinity;
    outline.forEach((a, n) => {
      const b = outline[(n + 1) % outline.length] ?? a;
      // Clip each edge to the strip in local (forward, sideways) coordinates.
      const sideA = (a.y - p.y) * ux - (a.x - p.x) * uy;
      const sideB = (b.y - p.y) * ux - (b.x - p.x) * uy;
      if (Math.min(sideA, sideB) > radius || Math.max(sideA, sideB) < -radius) return;
      const alongA = (a.x - p.x) * ux + (a.y - p.y) * uy;
      const alongB = (b.x - p.x) * ux + (b.y - p.y) * uy;
      if (Math.max(alongA, alongB) <= 0) return;
      const slope = sideB === sideA ? 0 : (alongB - alongA) / (sideB - sideA);
      const clippedA = alongA + (Math.max(-radius, Math.min(radius, sideA)) - sideA) * slope;
      const clippedB = alongB + (Math.max(-radius, Math.min(radius, sideB)) - sideB) * slope;
      const first = Math.min(clippedA, clippedB);
      if (first > 1e-6) reach = Math.min(reach, first);
    });
    if (Number.isFinite(reach) && reach > far + 1e-6) {
      far = reach;
      toward = { x: p.x + ux * reach, y: p.y + uy * reach };
    }
  }
  return toward;
}

/** The `place`-th `clear` spot of a spiral round `center`, plan mm (0: the center itself, also when there is no room for more). */
export function standAt(center: Vec2, place: number, clear: (p: Vec2) => boolean): Vec2 {
  let left = place;
  for (let n = 0; n < PLACES_TRIED; n++) {
    const reach = APART_MM * Math.sqrt(n);
    const angle = n * Math.PI * (3 - Math.sqrt(5));
    const p = { x: center.x + reach * Math.cos(angle), y: center.y + reach * Math.sin(angle) };
    if (n > 0 && !clear(p)) continue;
    if (left === 0) return p;
    left--;
  }
  return center;
}

/**
 * Where to put someone who starts walking: the room at `near` (what they were looking at), else a floor there that has
 * no rooms on it, else the largest room on the ground floor, one with a floor drawn under it if there is one. With no
 * rooms drawn, the same rule over the floors. In a cropped view all of it is what the crop leaves drawn, on the ground
 * floor or else the nearest level above it, then below. Null when the open view shows none of them.
 */
export function walkStart(elements: Readonly<Record<string, BimElement>>, options: WalkStartOptions = {}): WalkStart | null {
  const levels = elementsOfKind(elements, "level").sort((a, b) => a.elevationMm - b.elevationMm);
  const grade = Math.max(0, levels.findIndex((level) => level.elevationMm >= -GROUND_TOLERANCE_MM));
  const [ground] = levels.slice(grade);
  if (!options.drawnAt) return startOn(ground, levels, elements, options);
  for (const level of [...levels.slice(grade), ...levels.slice(0, grade).reverse()]) {
    const start = startOn(level, levels, elements, options);
    if (start) return start;
  }
  return null;
}

/** `walkStart` on one level. What is on no level is on it. */
function startOn(ground: Level | undefined, levels: readonly Level[], elements: Readonly<Record<string, BimElement>>, { near, place = 0, radiusMm, shown, drawnAt }: WalkStartOptions): WalkStart | null {
  const levelOf = new Map(levels.flatMap((level) => [[level.id as string, level], [level.name, level]] as const));

  const floorsOf = (items: ReadonlyArray<{ readonly id: ElementId; readonly level?: string; readonly outlines: ReadonlyArray<readonly Vec2[]> }>): Floor[] =>
    items.flatMap(({ id, level, outlines }) => {
      const on = level === undefined ? ground : levelOf.get(level);
      if (on !== ground) return [];
      return outlines.filter((outline) => outline.length >= 3).map((outline) => ({ elementId: id, outline, floorMm: ground?.elevationMm ?? 0 }));
    });

  const slabs = floorsOf(elementsOfKind(elements, "slab").filter((slab) => !shown || shown(slab.id)).map((slab) => ({ id: slab.id, level: slab.partition?.level, outlines: [slab.outline] })));

  const isUnder = (floor: Floor) => near !== undefined && containsPoint(floor.outline, near);
  const pick = (floors: readonly Floor[]): WalkStart | null => {
    const sized = floors.map((floor) => ({ floor, area: outlineAreaMm2(floor.outline) }));
    const under = sized.filter(({ floor }) => isUnder(floor));
    // The smallest room under what they look at (a closet drawn inside a larger zone), else the largest room there is.
    const order = under.length > 0 ? under.sort((a, b) => a.area - b.area) : sized.sort((a, b) => b.area - a.area);
    let bare: WalkStart | null = null;
    for (const { floor } of order) {
      const allowed = (p: Vec2) => !drawnAt || drawnAt(p, floor.floorMm);
      // A crop can leave less of a floor than the grid finds: then the point they look at.
      const middle = roomiestPoint(floor.outline, allowed) ?? (near && isUnder(floor) && allowed(near) ? near : null);
      if (!middle) continue;
      const at = standAt(middle, place, (p) => containsPoint(floor.outline, p) && edgeDistance(floor.outline, p) >= CLEAR_MM && allowed(p));
      const start = { at, floorMm: floor.floorMm, toward: longestView(floor.outline, at, radiusMm), elementId: floor.elementId };
      if (slabs.some((slab) => containsPoint(slab.outline, middle))) return start;
      bare ??= start;
    }
    return bare;
  };

  const rooms = floorsOf([
    ...elementsOfKind(elements, "space").map((space) => ({ id: space.id, level: space.levelId ?? space.partition?.level, outlines: spaceOutlines(elements, space) })),
    ...elementsOfKind(elements, "room").map((room) => ({ id: room.id, level: room.partition?.level, outlines: [room.outline] })),
  ]);
  // A yard, a warehouse or a study that stands apart from the rooms.
  const open = rooms.some(isUnder) ? [] : slabs.filter((slab) => isUnder(slab) && !rooms.some((room) => room.outline.some((p) => containsPoint(slab.outline, p))));
  return pick(open) ?? pick(rooms) ?? pick(slabs);
}

import { lineJoinsOf } from "../../joins/solve";
import type { BimElement, ElementId, Vec2 } from "../../types";
import { containsPoint } from "../space-geometry";
import type { Space } from "../types";
import { boundarySegmentsNear } from "./boundary-index";
import type { FaceFound, NoFace } from "./face-walk";

type Elements = Readonly<Record<string, BimElement>>;

/** Inside the body of a line-placed element (between a wall's two faces, doorways included): wall, not floor. */
export function inElementBody(elements: Elements, id: ElementId, at: Vec2): boolean {
  const outline = lineJoinsOf(elements, id)?.outline;
  return outline !== undefined && outline.length >= 3 && containsPoint(outline, at);
}

/** How far past a wall's face to look for floor (mm): clear of the tolerance corners are joined with. */
const PAST_FACE_MM = 1;

/** The room-bounding walls whose bodies hold a point, by id. Reads the one index cell the point is in. */
function bodiesAt(elements: Elements, levelId: ElementId, at: Vec2): ElementId[] {
  const near = boundarySegmentsNear(elements, levelId, { minX: at.x, minY: at.y, maxX: at.x, maxY: at.y });
  return [...new Set(near.map((seg) => seg.elementId))].filter((id) => inElementBody(elements, id, at));
}

/** The clear points beside the walls that hold `at`, straight out past their faces, and on past any wall touching those. */
function floorBeside(elements: Elements, levelId: ElementId, at: Vec2, holding: readonly ElementId[]): Vec2[] {
  const floor: Vec2[] = [];
  const passed = new Set<ElementId>();
  // Coincident wall layers can otherwise multiply the same probes at every step.
  const probed = new Set<string>();
  let inWalls: Array<{ readonly p: Vec2; readonly ids: readonly ElementId[] }> = [{ p: at, ids: holding }];
  while (inWalls.length > 0) {
    const next: typeof inWalls = [];
    for (const { p, ids } of inWalls) {
      for (const id of ids) {
        const line = passed.has(id) ? null : lineJoinsOf(elements, id);
        if (!line) continue;
        const off = (p.x - line.start.x) * line.n.x + (p.y - line.start.y) * line.n.y;
        for (const side of [1, -1]) {
          const step = side * (line.widthMm / 2 + PAST_FACE_MM) - off;
          const out = { x: p.x + line.n.x * step, y: p.y + line.n.y * step };
          const key = `${out.x},${out.y}`;
          if (probed.has(key)) continue;
          probed.add(key);
          const walls = bodiesAt(elements, levelId, out);
          if (walls.length === 0) floor.push(out);
          else next.push({ p: out, ids: walls });
        }
      }
    }
    // Only once the whole ring is read, so the order of the ids changes nothing.
    for (const { ids } of inWalls) for (const id of ids) passed.add(id);
    inWalls = next;
  }
  return floor;
}

/** The same region traced twice: it starts at the same corner each time. */
export const sameOutline = (a: readonly Vec2[], b: readonly Vec2[]): boolean => a.length === b.length && a.every((p, i) => p.x === b[i]?.x && p.y === b[i]?.y);

/**
 * The walls that hold `at` in their own body, when the region `outline` traced
 * around it is a wall's footprint, or runs behind the walls, and is no room.
 * It is a room when clear floor beside those walls lies in the same region: a
 * free-standing wall, or a wall's loose end, over the point bounds nothing there.
 *
 * `trace` finds the region at another point, the way `outline` was found. It
 * runs only for a point inside a wall.
 */
export function wallsOverPoint(elements: Elements, levelId: ElementId, outline: readonly Vec2[], at: Vec2, trace: (p: Vec2) => FaceFound | NoFace): ElementId[] {
  const holding = bodiesAt(elements, levelId, at);
  if (holding.length === 0) return [];
  const isRoom = floorBeside(elements, levelId, at, holding).some((p) => {
    const beside = trace(p);
    return beside.ok && sameOutline(beside.outline, outline);
  });
  return isRoom ? [] : holding;
}

/** The wall standing on an open room's stored point, when that is why it is open. */
export function wallOverRoomPoint(elements: Elements, space: Space): ElementId | null {
  const b = space.bounds;
  const id = b.kind === "bounded" ? b.open?.elementId : undefined;
  return b.kind === "bounded" && id && elements[id] && inElementBody(elements, id, b.seed) ? id : null;
}

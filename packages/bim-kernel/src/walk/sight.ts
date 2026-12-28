import { openingSillMm } from "../hosting/rows";
import type { RunPoint } from "../routing/types";
import { spatialOcclusionOf } from "../spatial-occlusion";
import { elementLevel } from "../surfaces/faces";
import type { BimElement } from "../types";

/** How far someone sees when nobody says. */
export const DEFAULT_WALK_SEES_MM = 12_000;
/** How far either side of straight ahead someone sees. */
const SIDE_DEG = 75;
/** This near, someone is noticed from any side. */
const NOTICED_MM = 1800;
/** What is looked at: a standing person's chest, so nobody is hidden by a low wall. */
const LOOK_AT_MM = 1400;
/** Farther up or down than this is another storey. */
const STOREY_MM = 2500;
/** How far past the middle of a wall an open door is looked through from. */
const PAST_WALL_MM = 5;

/** The hole an open door leaves: where its middle is, along the wall, and across it. */
interface Gap {
  readonly x: number;
  readonly y: number;
  readonly alongX: number;
  readonly alongY: number;
  readonly halfMm: number;
  readonly bottom: number;
  readonly top: number;
}

/**
 * What stands between two people in a walk: walls, columns and shut doors.
 * Glass doesn't, and neither does furniture. It reads the index the model
 * already keeps for lines of sight, made when it is first asked. A look then
 * costs the walls beside the line, and one more try for each door someone
 * opened that the line goes through.
 *
 * It says what is in the way, not who is noticed: that is `noticed`.
 */
export class WalkSight {
  /** Doors that stand open now, by id. */
  private readonly open = new Map<string, Gap>();

  constructor(private readonly elements: Readonly<Record<string, BimElement>>) {}

  /** A door someone or something moved. Its first state is shut. Anything else is ignored. */
  moved(id: string, state: number): void {
    if (state <= 0) {
      this.open.delete(id);
      return;
    }
    const gap = this.gapOf(id);
    if (gap) this.open.set(id, gap);
  }

  /** A play starts with every door as the model has it. */
  startOver(): void {
    this.open.clear();
  }

  /** Whatever stood open in the model as it was before someone changed it still does. */
  goOnFrom(was: WalkSight): void {
    for (const id of was.open.keys()) this.moved(id, 1);
  }

  /** Make the index now, so the first look isn't a slow frame. It is made once per model and shared. */
  prepare(): void {
    spatialOcclusionOf({ elements: this.elements });
  }

  /** Whether nothing stands between two people whose feet are here. */
  clear(from: RunPoint, to: RunPoint): boolean {
    if (Math.abs(from.z - to.z) > STOREY_MM) return false;
    // Level, so a step or a low deck between two people is no floor between them.
    const z = Math.max(from.z, to.z) + LOOK_AT_MM;
    return this.free(from.x, from.y, to.x, to.y, z, this.open.size);
  }

  private free(ax: number, ay: number, bx: number, by: number, z: number, tries: number): boolean {
    if (!spatialOcclusionOf({ elements: this.elements }).isOccluded(ax, ay, z, bx, by, z)) return true;
    if (tries <= 0) return false;
    const [dx, dy] = [bx - ax, by - ay];
    const length = Math.hypot(dx, dy);
    for (const gap of this.open.values()) {
      if (z < gap.bottom || z > gap.top) continue;
      const cross = dx * gap.alongY - dy * gap.alongX;
      if (Math.abs(cross) < 1e-9) continue;
      const t = ((gap.x - ax) * gap.alongY - (gap.y - ay) * gap.alongX) / cross;
      const past = PAST_WALL_MM / length;
      if (t <= past || t >= 1 - past) continue;
      const along = (ax + dx * t - gap.x) * gap.alongX + (ay + dy * t - gap.y) * gap.alongY;
      if (Math.abs(along) > gap.halfMm) continue;
      // Through this door: both sides of it must be clear, each perhaps through another.
      const [near, far] = [t - past, t + past];
      return this.free(ax, ay, ax + dx * near, ay + dy * near, z, tries - 1) && this.free(ax + dx * far, ay + dy * far, bx, by, z, tries - 1);
    }
    return false;
  }

  private gapOf(id: string): Gap | null {
    const door = this.elements[id];
    const host = door?.kind === "opening" ? this.elements[door.hostId] : undefined;
    if (door?.kind !== "opening" || host?.kind !== "wall") return null;
    const length = Math.hypot(host.end.x - host.start.x, host.end.y - host.start.y);
    if (!(length > 0)) return null;
    const alongX = (host.end.x - host.start.x) / length;
    const alongY = (host.end.y - host.start.y) / length;
    const bottom = (elementLevel(this.elements, host)?.elevationMm ?? 0) + openingSillMm(door, this.elements);
    return { x: host.start.x + alongX * door.offset, y: host.start.y + alongY * door.offset, alongX, alongY, halfMm: door.width / 2, bottom, top: bottom + door.height };
  }
}

/** Whether someone facing `heading` would notice a person there: near enough, and ahead of them or right beside them. */
export function noticed(from: RunPoint, heading: { readonly x: number; readonly y: number }, to: RunPoint, withinMm: number): boolean {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const mm = Math.hypot(dx, dy);
  if (mm > withinMm) return false;
  if (mm <= NOTICED_MM) return true;
  const ahead = (dx * heading.x + dy * heading.y) / (mm * (Math.hypot(heading.x, heading.y) || 1));
  return ahead >= Math.cos((SIDE_DEG * Math.PI) / 180);
}

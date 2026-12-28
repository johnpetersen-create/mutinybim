// SPDX-License-Identifier: Apache-2.0
/**
 * Keeps the floors of the rooms near the camera up to date with what stands on
 * them (`room-cover.ts`), nearest first, a little in each frame. A change takes
 * only the rooms it is in.
 */
import { Vector3 } from "three";
import type { Solid } from "./native-geometry";
import { apart, CELL_M, floorCover, lookBox, planBox, StandingSolids, standsOver, type FloorCover } from "./room-cover";
import { sameRect, type MappedRoom, type RoomMap } from "./room-map";

/** Farther off, nobody sees it. */
const SEEN_M = 40;
/** Someone who has gone this far may see other floors. */
const AGAIN_M = 3;
/** Look at the clock after this many solids. */
const AT_ONCE = 256;

export class CoverWork {
  private solids: readonly Solid[] = [];
  /** Whether `known` is of other solids. */
  private behind = false;
  private readonly known = new Set<Solid>();
  private readonly standing = new StandingSolids();
  private going: Generator<void, void> | null = null;
  private rooms: readonly MappedRoom[] | null = null;
  /** Where the camera is. Work that was stopped goes on for whoever looks now, not for who began it. */
  private readonly eye = new Vector3();
  /** Where the camera was when there was nothing left to do near it. Null: there may be. */
  private doneAt: Vector3 | null = null;

  constructor(private readonly map: RoomMap) {}

  /** What stands in the building now. One that didn't change is the same object as before. */
  setSolids(solids: readonly Solid[]): void {
    this.solids = solids;
    this.behind = true;
    this.going = this.doneAt = null;
  }

  /** Whether there is more to do near the camera, as far as is known. */
  get busy(): boolean {
    return this.going !== null;
  }

  /** Go on while there is time. True while floors that were worked out aren't in the picture yet. */
  work(eye: Vector3, more: () => boolean): boolean {
    this.eye.copy(eye);
    if (this.map.rooms !== this.rooms) {
      this.rooms = this.map.rooms;
      this.doneAt = null;
    }
    const { news } = this.map;
    if (this.doneAt && this.doneAt.distanceToSquared(eye) < AGAIN_M ** 2) return news.runs.length > 0;
    this.going ??= this.steps();
    while (more()) {
      if (!this.going.next().done) continue;
      this.going = null;
      this.doneAt = eye.clone();
      break;
    }
    return news.runs.length > 0;
  }

  /** What is nearest goes by where the camera is by then. */
  private *steps(): Generator<void, void> {
    // Once for each change: walking on asks nothing of the shapes.
    if (this.behind) yield* this.catchUp();
    for (let next = this.nearest(this.eye); next; next = this.nearest(this.eye)) {
      const { volume, rect, floorM } = next;
      let cover: FloorCover | null = null;
      // The space over a room with no ceiling has no floor.
      if (this.map.openBelow(next) === 0) cover = yield* floorCover(rect, floorM, this.standing.within(lookBox(rect), floorM));
      // The map can have moved meanwhile.
      const room = this.map.rooms.find((one) => one.volume === volume && sameRect(one.rect, rect));
      if (room && cover) this.map.setCover(room, cover);
      else if (room) room.covered = true;
      yield;
    }
  }

  /** Take in what came and what went. Can stop anywhere and start over. */
  private *catchUp(): Generator<void, void> {
    const { known, standing } = this, now = new Set(this.solids);
    let n = 0;
    for (const solid of known) {
      if (!now.has(solid)) {
        known.delete(solid);
        standing.delete(solid);
        this.touch(solid);
      }
      if (++n % AT_ONCE === 0) yield;
    }
    for (const solid of now) {
      if (!known.has(solid)) {
        known.add(solid);
        standing.add(solid);
        this.touch(solid);
      }
      if (++n % AT_ONCE === 0) yield;
    }
    this.behind = false;
  }

  /** The rooms it stands in, or beside, are to be worked out again. */
  private touch(solid: Solid): void {
    for (const room of this.map.rooms) if (room.covered && standsOver(solid, room.floorM) && !apart(planBox(solid), lookBox(room.rect))) room.covered = false;
  }

  private nearest({ x, y, z }: Vector3): MappedRoom | null {
    let near = SEEN_M, found: MappedRoom | null = null;
    for (const room of this.map.rooms) {
      if (room.covered) continue;
      const { rect, floorM, topM } = room;
      const away = Math.hypot(outside(x, rect.x * CELL_M, (rect.x + rect.w) * CELL_M), outside(y, floorM, topM), outside(z, rect.z * CELL_M, (rect.z + rect.h) * CELL_M));
      if (away < near) {
        near = away;
        found = room;
      }
    }
    return found;
  }
}

const outside = (at: number, from: number, to: number): number => Math.max(from - at, 0, at - to);

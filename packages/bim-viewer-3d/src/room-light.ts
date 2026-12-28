// SPDX-License-Identifier: Apache-2.0
/**
 * Light kept per room. Each room near the camera has an even light of its own,
 * from what is left of the day in it and from its own lamps, so a lit room
 * shows through its windows and leaves the walls outside dark. Nothing here is
 * worked out while nothing changes.
 */
import { OpenEdgeReader, RoomVolumeReader, type BimElement } from "@permitzip/bim-kernel";
import { Color, type Vector3 } from "three";
import { CoverWork } from "./cover-work";
import type { Solid } from "./native-geometry";
import { brighter, holdBack, lampInRoom, LampSum, type LampGrid, type RoomLamp } from "./room-lamps";
import { CELL_M } from "./room-cover";
import { RoomMap, SIDE, type EvenLight } from "./room-map";
import { passLight, type Lit } from "./room-passing";
import { RoomLightGrid } from "./room-shader";

/** What a floor gives a ceiling of the light a lamp throws straight on it, where that lamp isn't drawn as a light. */
const OFF_FLOOR = 0.5;

/** How rooms are lit, as `SceneLightingController` has it. */
export interface RoomsLit {
  /** Counts up with every change of any of this. */
  readonly version: number;
  /** The lamps that shine indoors, and all that hang there. Null while they are lost in the daylight. */
  readonly lamps: LampGrid<RoomLamp> | null;
  readonly hung: LampGrid<RoomLamp> | null;
  /** Whether a lamp is one of the few that shine as lights of their own now. */
  drawn(lamp: RoomLamp): boolean;
  /** How far the lamps of a flicker group are lit, 0 to 1. */
  level(group: number): number;
  /** White, as eyes used to the lamps see it. */
  readonly seen: Color;
  /** The day's light in a room, written to these. */
  day(sky: Color, ground: Color): void;
  /** A ceiling gives a floor this much of what the floor gives the ceiling. */
  readonly fromAbove: number;
}

interface LampsOf {
  /** The room, and what is over it with no ceiling between. */
  readonly slots: number[];
  readonly areaM2: number;
  readonly lamps: RoomLamp[];
  /** What the room gives back of its lamps, and what those that aren't drawn as lights put on its floor. */
  readonly back: LampSum;
  readonly floor: LampSum;
  /** What all of them put on its floor, whichever are drawn. */
  readonly onFloor: LampSum;
}

export class RoomLight {
  readonly map = new RoomMap();
  readonly grid = new RoomLightGrid(this.map);
  private readonly covers = new CoverWork(this.map);
  private readonly reader = new RoomVolumeReader();
  private readonly edges = new OpenEdgeReader();
  /** The model whose open edges are still to be read: nobody needs them before lamps are lit. */
  private unread: Readonly<Record<string, BimElement>> | null = null;
  /** The light of each room on the map by lamplight, by its number. */
  private readonly lights: Lit[] = [];
  private lampsOf = new Map<number, LampsOf>();
  private lamps: LampGrid<RoomLamp> | null = null;
  private hung: LampGrid<RoomLamp> | null = null;
  private lit = -1;
  private readonly back = new Color();
  private readonly floor = new Color();
  private readonly scratch = new Color();
  private readonly dayAbove = new Color();
  private readonly dayBelow = new Color();

  /** The model as it is drawn now, and what stands in it. */
  setModel(elements: Readonly<Record<string, BimElement>>, solids: readonly Solid[] = []): void {
    this.map.setRooms(this.reader.read(elements));
    this.unread = elements;
    this.covers.setSolids(solids);
  }

  /** Work out how covered the floors near are, while there is time. True when the picture changes with it. */
  cover(eye: Vector3, more: () => boolean): boolean {
    return this.grid.shown && this.covers.work(eye, more);
  }

  /** Whether floors near are still to be worked out. */
  get covering(): boolean {
    return this.covers.busy;
  }

  /** Before a picture from `eye` is drawn. Null: rooms have no light of their own. `whole`: with every floor worked out, for a picture that is kept. */
  light(eye: Vector3, lit: RoomsLit | null, whole = false): void {
    const { map, grid } = this;
    grid.shown = lit !== null;
    if (!lit) return;
    const moved = map.around(eye.x, eye.y, eye.z);
    grid.differ = lit.hung !== null;
    let opened = false;
    if (this.unread && lit.hung) {
      opened = map.setEdges(this.edges.read(this.unread, this.reader.read(this.unread)));
      this.unread = null;
    }
    if (moved || lit.lamps !== this.lamps || lit.hung !== this.hung) this.findLamps(lit);
    if (moved || opened || lit.version !== this.lit) this.fill(lit);
    this.lit = lit.version;
    if (whole) this.cover(eye, () => true);
    grid.send();
  }

  /** Which room each lamp on the map is in. */
  private findLamps({ lamps, hung }: RoomsLit): void {
    this.lamps = lamps;
    this.hung = hung;
    this.lampsOf = new Map();
    if (hung) this.eachLamp(hung, () => {});
    if (lamps) this.eachLamp(lamps, (lamp, room) => room.lamps.push(lamp));
    for (const room of this.map.rooms) if (!this.lampsOf.has(room.slot)) this.lampsOf.get(this.map.openBelow(room))?.slots.push(room.slot);
  }

  private eachLamp(lamps: LampGrid<RoomLamp>, visit: (lamp: RoomLamp, room: LampsOf) => void): void {
    const { map } = this, half = (SIDE * CELL_M) / 2;
    lamps.near(map.originX * CELL_M + half, map.originZ * CELL_M + half, half * Math.SQRT2, (lamp) => {
      // Asked halfway to the floor: the lamp itself can hang over the ceiling line.
      const slot = map.slotAt(lamp.pos[0], lamp.pos[1] - lamp.mountM / 2, lamp.pos[2]), areaMm2 = map.rooms[slot - 1]?.volume.areaMm2;
      if (areaMm2 === undefined) return;
      let room = this.lampsOf.get(slot);
      if (!room) this.lampsOf.set(slot, room = { slots: [slot], areaM2: areaMm2 / 1e6, lamps: [], back: new LampSum(), floor: new LampSum(), onFloor: new LampSum() });
      visit(lamp, room);
    });
  }

  private fill(lit: RoomsLit): void {
    const { map, dayAbove, dayBelow } = this;
    lit.day(dayAbove, dayBelow);
    if (!lit.hung) {
      const day: EvenLight = { sky: dayAbove, ground: dayBelow };
      for (const { slot } of map.rooms) map.setLight(slot, day);
      return;
    }
    const { lights } = this;
    while (lights.length < map.rooms.length + 1) lights.push({ from: "none", sky: new Color(), ground: new Color(), passed: new Color() });
    for (const light of lights) light.from = "none";
    for (const room of this.lampsOf.values()) this.lightOf(room, lit);
    passLight(map, lights, dayAbove, dayBelow);
    // One with no lamp and no way in for light keeps the scene's.
    for (const { slot } of map.rooms) {
      const light = lights[slot];
      map.setLight(slot, light && light.from !== "none" ? light : null);
    }
  }

  private lightOf(room: LampsOf, lit: RoomsLit): void {
    const { back, floor, scratch, lights } = this;
    room.back.clear();
    room.floor.clear();
    room.onFloor.clear();
    for (const lamp of room.lamps) {
      const light = lampInRoom(lamp, room.areaM2);
      room.back.add(lamp, light.back);
      room.onFloor.add(lamp, light.floor);
      if (!lit.drawn(lamp)) room.floor.add(lamp, light.floor);
    }
    room.back.light(lit.level, lit.seen, back);
    room.floor.light(lit.level, lit.seen, floor);
    for (const slot of room.slots) {
      const light = lights[slot];
      if (!light) continue;
      light.from = "lamps";
      // Whichever is more, the day or the lamps, as for the light round the camera.
      brighter(light.sky.copy(this.dayAbove), holdBack(scratch.copy(back).multiplyScalar(lit.fromAbove).add(floor)));
      brighter(light.ground.copy(this.dayBelow), holdBack(scratch.copy(floor).multiplyScalar(OFF_FLOOR).add(back)));
      // All of its lamps count here: which few are drawn as lights goes by where one stands.
      holdBack(room.onFloor.light(lit.level, lit.seen, light.passed).multiplyScalar(OFF_FLOOR).add(back));
    }
  }

  dispose(): void {
    this.grid.dispose();
  }
}

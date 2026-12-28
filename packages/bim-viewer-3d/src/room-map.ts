// SPDX-License-Identifier: Apache-2.0
/**
 * Which room every place is in, how covered its floor is there, and each
 * room's light, in one picture the shaders read (`room-shader.ts`). It shows a
 * square of the plan round the camera, once for each storey near it, so it is
 * as big for a tower as for a house.
 */
import type { OpenEdge, RoomVolume } from "@permitzip/bim-kernel";
import { MM } from "./coords";
import { carried, CELL_M, FOOT_M, HEAD_M, type CellRect, type FloorCover } from "./room-cover";

/** Cells along one side of a storey's map. */
export const SIDE = 512;
export const MAP_WIDTH = 2048;
const ACROSS = MAP_WIDTH / SIDE;
/** Storeys that fit. */
export const STOREYS = 8;
/** Where the tables start, under the maps. The first row finds the storey of a height, the others hold the rooms. */
export const TABLE_ROW = (STOREYS / ACROSS) * SIDE;
const TABLE_ROWS = 16;
/** Under them, the places where rooms are open to each other. */
export const EDGE_ROW = TABLE_ROW + TABLE_ROWS;
const EDGE_ROWS = 8;
export const MAP_HEIGHT = EDGE_ROW + EDGE_ROWS;
/** For a room: its light from above, its light from below, how high it reaches, and its floor with where its open edges are. */
export const ROOM_TEXELS = 4;
/** For an open edge, as one of its rooms has it: one end, the other end, its heights and how far in it is felt, and the light from above and from below there. */
export const EDGE_TEXELS = 5;
/** Open edges of one room that show: the widest. */
export const MOST_EDGES_OF_ROOM = 8;
const MOST_EDGES = Math.min(4096, Math.floor((EDGE_ROWS * MAP_WIDTH) / EDGE_TEXELS));
/** Ends are kept this finely, metres, from this far before the map. */
export const EDGE_STEP_M = 0.02;
export const EDGE_BEFORE_M = 400;
/** Their heights over the floor, and how far in they are felt, metres. */
export const EDGE_HIGH_STEP_M = 0.1;
export const EDGE_REACH_STEP_M = 0.05;
const MOST_ROOMS = (TABLE_ROWS - 1) * (MAP_WIDTH / ROOM_TEXELS) - 1;
/** Heights are looked up this finely, metres. */
export const HEIGHT_STEP_M = 0.1;
/** The lowest height that is looked up is this far under the lowest floor. */
const UNDER_M = 1;
/** Floors this near each other in height are one storey of the map. */
const SAME_FLOOR_M = 0.3;
const WIDE_M = SIDE * CELL_M;
/** The map moves along once this much farther off than it need be. */
const MOVES_M = WIDE_M * 0.2;

/** Light that comes evenly from above and from below, linear. */
export interface EvenLight {
  readonly sky: { readonly r: number; readonly g: number; readonly b: number };
  readonly ground: { readonly r: number; readonly g: number; readonly b: number };
}

export interface MappedRoom {
  readonly volume: RoomVolume;
  /** Its number in the picture, from 1. */
  readonly slot: number;
  readonly floorM: number;
  /** Its walls and what hangs in it are in it up to here: the structure over it, when no ceiling hides that. */
  readonly topM: number;
  /** What faces up is in it only up to here. Higher it is a roof, or the top of a ceiling. */
  readonly shelfM: number;
  /** The cells of it that are on the map, and one more all round. */
  readonly rect: CellRect;
  readonly cells: Uint8Array;
  /** Null until it is worked out. */
  cover: FloorCover | null;
  /** Whether that still holds. What was known before shows until it does. */
  covered: boolean;
}

/** Where two rooms on the map are open to each other. */
export interface MappedEdge {
  readonly slots: readonly [number, number];
  readonly wideM: number;
  readonly highM: number;
  /** Its place in the picture for each of the two rooms. Null: it isn't shown, the picture had no place left for it. */
  readonly at: readonly [number, number] | null;
}

/** What `cells` says of a cell: in the room, or right beside it. */
const IN = 1, BESIDE = 2;

const FOOT_CM = Math.round(FOOT_M * 100);

const NO_LIGHT = { r: 0, g: 0, b: 0 };

export const sameRect = (a: CellRect, b: CellRect): boolean => a.x === b.x && a.z === b.z && a.w === b.w && a.h === b.h;

const cellOf = (m: number): number => Math.floor(m / CELL_M);

/** The cells of `rect` whose middle is inside the outlines, and those beside them. */
function cellsOf({ outlines }: RoomVolume, rect: CellRect): Uint8Array {
  const { w, h } = rect, out = new Uint8Array(w * h);
  const cuts: number[] = [];
  for (const outline of outlines) for (let row = 0; row < h; row++) {
    const y = -((rect.z + row + 0.5) * CELL_M) / MM;
    cuts.length = 0;
    let from = outline[outline.length - 1];
    for (const to of outline) {
      if (from && from.y > y !== to.y > y) cuts.push((((to.x - from.x) * (y - from.y)) / (to.y - from.y) + from.x) * MM);
      from = to;
    }
    cuts.sort((a, b) => a - b);
    for (let i = 0; i + 1 < cuts.length; i += 2) {
      const first = Math.max(0, Math.ceil((cuts[i] ?? 0) / CELL_M - 0.5) - rect.x), end = Math.min(w, Math.ceil((cuts[i + 1] ?? 0) / CELL_M - 0.5) - rect.x);
      if (first < end) out.fill(IN, row * w + first, row * w + end);
    }
  }
  for (let at = 0; at < out.length; at++) {
    if (out[at] === IN) continue;
    const col = at % w;
    if ((col > 0 && out[at - 1] === IN) || (col < w - 1 && out[at + 1] === IN) || out[at - w] === IN || out[at + w] === IN) out[at] = BESIDE;
  }
  return out;
}

/** What the picture has new since it was last sent. */
export interface MapNews {
  /** All of it. */
  whole: boolean;
  /** Else these runs of texels, each by its first one and how many, none of them over the end of a row. */
  readonly runs: { readonly first: number; readonly count: number }[];
}

export class RoomMap {
  readonly data = new Uint8Array(MAP_WIDTH * MAP_HEIGHT * 4);
  /** The first cell of the map, counted from the scene's origin. */
  originX = 0;
  originZ = 0;
  /** The height the storeys are looked up from, metres. */
  baseY = 0;
  readonly news: MapNews = { whole: false, runs: [] };
  rooms: readonly MappedRoom[] = [];
  edges: readonly MappedEdge[] = [];
  private openEdges: readonly OpenEdge[] = [];
  private volumes: readonly RoomVolume[] = [];
  /** The floors of all storeys, and which of them is the first on the map. */
  private floors: readonly number[] = [];
  private firstFloor = 0;
  private shownFloors: readonly number[] = [];
  /** Where all the rooms are, scene metres. */
  private extent = { x0: 0, x1: 0, z0: 0, z1: 0 };
  private placed = false;

  /** The rooms as they are now. The map has them after the next `around`. */
  setRooms(volumes: readonly RoomVolume[]): void {
    if (volumes === this.volumes) return;
    this.volumes = volumes;
    this.floors = floorsOf(volumes);
    const { extent } = this;
    extent.x0 = extent.z0 = Infinity;
    extent.x1 = extent.z1 = -Infinity;
    for (const { box } of volumes) {
      extent.x0 = Math.min(extent.x0, box.minX * MM);
      extent.x1 = Math.max(extent.x1, box.maxX * MM);
      extent.z0 = Math.min(extent.z0, -box.maxY * MM);
      extent.z1 = Math.max(extent.z1, -box.minY * MM);
    }
    this.placed = false;
  }

  /** Where rooms are open to each other now. True when that is something else than before. */
  setEdges(edges: readonly OpenEdge[]): boolean {
    if (edges === this.openEdges) return false;
    this.openEdges = edges;
    this.layEdges();
    return true;
  }

  /** Keep the map round this place, or on the building when that is farther off. True when it moved, so other rooms are on it. */
  around(x: number, y: number, z: number): boolean {
    if (this.volumes.length === 0) {
      const emptied = this.rooms.length > 0;
      if (emptied) this.lay();
      return emptied;
    }
    const { extent, floors } = this;
    const cx = within(x, extent.x0, extent.x1), cz = within(z, extent.z0, extent.z1);
    const storey = Math.max(0, floors.filter((floor) => floor <= y).length - 1);
    const first = Math.max(0, Math.min(storey - STOREYS / 2, floors.length - STOREYS));
    const half = WIDE_M / 2;
    const near = Math.abs(cx - half - this.originX * CELL_M) < MOVES_M && Math.abs(cz - half - this.originZ * CELL_M) < MOVES_M && Math.abs(first - this.firstFloor) < STOREYS / 4;
    if (this.placed && near) return false;
    this.originX = cellOf(cx - half);
    this.originZ = cellOf(cz - half);
    this.firstFloor = first;
    this.placed = true;
    this.lay();
    return true;
  }

  /** Lay out every room near, and draw the map anew. A room that stays as it was has its cells already. */
  private lay(): void {
    const { originX, originZ, data } = this;
    const before = new Map(this.rooms.map((room) => [room.volume.id, room]));
    const floors = this.floors.slice(this.firstFloor, this.firstFloor + STOREYS);
    this.shownFloors = floors;
    this.baseY = (floors[0] ?? 0) - UNDER_M;
    const rooms: MappedRoom[] = [];
    for (const volume of this.volumes) {
      const { box, structure } = volume, floorM = volume.floorMm * MM;
      const topM = Math.max(volume.topMm, structure?.highMm ?? 0) * MM, shelfM = Math.min(volume.topMm, structure?.lowMm ?? Infinity) * MM;
      if (rooms.length >= MOST_ROOMS) break;
      if (topM <= this.baseY || floorM > (floors[floors.length - 1] ?? 0) + SAME_FLOOR_M) continue;
      const x0 = Math.max(cellOf(box.minX * MM) - 1, originX), x1 = Math.min(cellOf(box.maxX * MM) + 2, originX + SIDE);
      const z0 = Math.max(cellOf(-box.maxY * MM) - 1, originZ), z1 = Math.min(cellOf(-box.minY * MM) + 2, originZ + SIDE);
      if (x0 >= x1 || z0 >= z1) continue;
      const rect: CellRect = { x: x0, z: z0, w: x1 - x0, h: z1 - z0 };
      const was = before.get(volume.id), same = was?.volume === volume && sameRect(was.rect, rect) ? was : null;
      const cover = same ? same.cover : was?.cover && was.floorM === floorM ? carried(was.cover, was.rect, rect) : null;
      rooms.push({ volume, slot: rooms.length + 1, floorM, topM, shelfM, rect, cells: same?.cells ?? cellsOf(volume, rect), cover, covered: same?.covered ?? false });
    }
    this.rooms = rooms;
    data.fill(0);
    this.drawStoreys(floors);
    for (const [storey, floor] of floors.entries()) {
      const next = floors[storey + 1] ?? Infinity;
      const own = rooms.filter((room) => Math.abs(room.floorM - floor) < SAME_FLOOR_M);
      // A tall room is in the storeys over its own too, under the rooms that have their floor there.
      const tall = rooms.filter((room) => room.floorM <= floor - SAME_FLOOR_M && room.floorM < next && room.topM > floor + SAME_FLOOR_M);
      for (const room of tall) this.draw(room, storey, IN);
      for (const room of own) this.draw(room, storey, IN);
      // Round the edges only where no room is: a floor runs on under a door.
      for (const room of own) this.draw(room, storey, BESIDE);
    }
    for (const room of rooms) this.drawExtent(room);
    this.layEdges();
    this.news.whole = true;
    this.news.runs.length = 0;
  }

  /** Give each open edge between two rooms on the map its place in the picture, the widest first. Their light comes with `setMeeting`. */
  private layEdges(): void {
    const { data, openEdges, rooms } = this;
    const from = EDGE_ROW * MAP_WIDTH * 4;
    data.fill(0, from);
    this.edges = [];
    const slots = new Map(openEdges.length > 0 ? rooms.map(({ volume, slot }) => [volume.id, slot]) : []);
    const near = openEdges.flatMap((edge) => {
      const a = slots.get(edge.between[0]), b = slots.get(edge.between[1]);
      return a && b ? [{ edge, slots: [a, b] as const, wideM: Math.hypot(edge.end.x - edge.start.x, edge.end.y - edge.start.y) * MM, highM: (edge.topMm - edge.bottomMm) * MM }] : [];
    }).sort((p, q) => q.wideM * q.highM - p.wideM * p.highM);
    const of = new Map<number, number>(), shown = new Set<(typeof near)[number]>();
    let left = MOST_EDGES;
    for (const one of near) {
      if (left < 2 || one.slots.some((slot) => (of.get(slot) ?? 0) >= MOST_EDGES_OF_ROOM)) continue;
      for (const slot of one.slots) of.set(slot, (of.get(slot) ?? 0) + 1);
      shown.add(one);
      left -= 2;
    }
    // Those of one room are side by side.
    const next = new Map<number, number>();
    let first = 0;
    for (const { slot } of rooms) {
      const count = of.get(slot) ?? 0, at = (this.rowOf(slot) + 3) * 4;
      data[at + 2] = first & 255;
      data[at + 3] = (count << 4) + (count > 0 ? first >> 8 : 0);
      if (count > 0) next.set(slot, first);
      else data[at + 2] = 0;
      first += count;
    }
    const placeOf = (slot: number): number => {
      const place = next.get(slot) ?? 0;
      next.set(slot, place + 1);
      return place;
    };
    this.edges = near.map((one) => {
      if (!shown.has(one)) return { slots: one.slots, wideM: one.wideM, highM: one.highM, at: null };
      const at = [placeOf(one.slots[0]), placeOf(one.slots[1])] as const;
      for (const [side, slot] of one.slots.entries()) this.drawEdge(at[side] as number, one.edge, (rooms[slot - 1] as MappedRoom).floorM);
      return { slots: one.slots, wideM: one.wideM, highM: one.highM, at };
    });
    this.tell((TABLE_ROW + 1) * MAP_WIDTH, (MAP_HEIGHT - TABLE_ROW - 1) * MAP_WIDTH);
  }

  /** These texels are new. three.js sends each run as one row, so one that goes on into the next is told in parts. */
  private tell(first: number, count: number): void {
    const { news } = this;
    for (let at = first; at < first + count && !news.whole;) {
      const end = Math.min(first + count, (Math.floor(at / MAP_WIDTH) + 1) * MAP_WIDTH);
      news.runs.push({ first: at, count: end - at });
      at = end;
    }
  }

  private drawEdge(place: number, { start, end, bottomMm, topMm }: OpenEdge, floorM: number): void {
    const fine = (m: number, origin: number) => Math.max(0, Math.min(65535, Math.round((m - origin * CELL_M + EDGE_BEFORE_M) / EDGE_STEP_M)));
    const high = (mm: number) => Math.max(0, Math.min(255, Math.round((mm * MM - floorM) / EDGE_HIGH_STEP_M)));
    const at = (EDGE_ROW * MAP_WIDTH + place * EDGE_TEXELS) * 4;
    for (const [i, { x, y }] of [start, end].entries()) {
      const a = fine(x * MM, this.originX), b = fine(-y * MM, this.originZ);
      this.data.set([a & 255, a >> 8, b & 255, b >> 8], at + i * 4);
    }
    this.data.set([high(bottomMm), high(topMm)], at + 8);
  }

  /** The light where a room is open to another, and how far in it is felt. */
  setMeeting(place: number, light: EvenLight, reachM: number): void {
    const { data } = this, first = EDGE_ROW * MAP_WIDTH + place * EDGE_TEXELS + 2;
    const reach = Math.max(1, Math.min(255, Math.round(reachM / EDGE_REACH_STEP_M))), same = data[first * 4 + 2] === reach;
    data[first * 4 + 2] = reach;
    if (this.writeLight(first + 1, light) || !same) this.tell(first, 3);
  }

  /** Which storey each height is in: the one with the highest floor at or under it. */
  private drawStoreys(floors: readonly number[]): void {
    let storey = 0;
    for (let i = 0; i < MAP_WIDTH; i++) {
      const y = this.baseY + (i + 1) * HEIGHT_STEP_M;
      while ((floors[storey] ?? Infinity) <= y) storey++;
      this.data[(TABLE_ROW * MAP_WIDTH + i) * 4] = storey;
    }
  }

  private draw({ slot, rect, cells, cover, floorM }: MappedRoom, storey: number, what: number): void {
    const { data } = this;
    const left = (storey % ACROSS) * SIDE + rect.x - this.originX, top = Math.floor(storey / ACROSS) * SIDE + rect.z - this.originZ;
    const covered = this.standsIn(floorM, storey) ? cover : null;
    for (let row = 0; row < rect.h; row++) for (let col = 0; col < rect.w; col++) {
      const from = row * rect.w + col;
      if (cells[from] !== what) continue;
      const at = ((top + row) * MAP_WIDTH + left + col) * 4;
      if (what === BESIDE && (data[at] || data[at + 1])) continue;
      data[at] = slot & 255;
      data[at + 1] = slot >> 8;
      data[at + 2] = covered?.open[from] ?? 255;
      data[at + 3] = covered?.reach[from] ?? FOOT_CM;
    }
  }

  /** Whether what covers a floor at this height is in a storey of the map: its own, and one that starts a step up. */
  private standsIn(floorM: number, storey: number): boolean {
    const over = (this.shownFloors[storey] ?? Infinity) - floorM;
    return over > -SAME_FLOOR_M && over < HEAD_M;
  }

  /** How covered a room's floor is has been worked out. Only its own cells change. */
  setCover(room: MappedRoom, cover: FloorCover): void {
    const { data, news } = this, { rect, slot } = room;
    room.cover = cover;
    room.covered = true;
    for (const storey of this.shownFloors.keys()) {
      if (!this.standsIn(room.floorM, storey)) continue;
      const left = (storey % ACROSS) * SIDE + rect.x - this.originX, top = Math.floor(storey / ACROSS) * SIDE + rect.z - this.originZ;
      for (let row = 0; row < rect.h; row++) {
        const first = (top + row) * MAP_WIDTH + left;
        for (let col = 0; col < rect.w; col++) {
          const at = (first + col) * 4, from = row * rect.w + col;
          if (data[at] !== (slot & 255) || data[at + 1] !== slot >> 8) continue;
          data[at + 2] = cover.open[from] ?? 255;
          data[at + 3] = cover.reach[from] ?? FOOT_CM;
        }
        if (!news.whole) news.runs.push({ first, count: rect.w });
      }
    }
  }

  private rowOf(slot: number): number {
    return (TABLE_ROW + 1) * MAP_WIDTH + slot * ROOM_TEXELS;
  }

  /** Where a room's floor is, and how high it reaches. */
  private drawExtent({ slot, floorM, topM, shelfM }: MappedRoom): void {
    const cm = (m: number) => Math.max(0, Math.min(65535, Math.round((m - this.baseY) * 100)));
    const shelf = cm(shelfM), top = cm(topM), floor = cm(floorM);
    this.data.set([shelf & 255, shelf >> 8, top & 255, top >> 8, floor & 255, floor >> 8], (this.rowOf(slot) + 2) * 4);
  }

  /** Null: it has no light of its own, and keeps that of the whole scene. */
  setLight(slot: number, light: EvenLight | null): void {
    const first = this.rowOf(slot);
    if (this.writeLight(first, light)) this.tell(first, 2);
  }

  /** Two texels from this one on. True when they say something else than before. */
  private writeLight(first: number, light: EvenLight | null): boolean {
    const { data } = this;
    let same = true;
    for (const [i, { r, g, b }] of [light?.sky ?? NO_LIGHT, light?.ground ?? NO_LIGHT].entries()) {
      // Three numbers up to 1 and a power of two they share.
      const most = Math.max(r, g, b), power = most > 1e-6 ? Math.ceil(Math.log2(most)) : -128, scale = 255 / 2 ** power;
      const texel = light ? [Math.round(r * scale), Math.round(g * scale), Math.round(b * scale), Math.max(1, power + 128)] : [0, 0, 0, 0];
      for (const [k, value] of texel.entries()) {
        const at = (first + i) * 4 + k;
        if (data[at] !== value) same = false;
        data[at] = value;
      }
    }
    return !same;
  }

  /** The room under this one, when nothing is built between them: the space over a room that has no ceiling. Else 0. */
  openBelow({ slot, volume, floorM, rect, cells }: MappedRoom): number {
    const at = cells.indexOf(IN), under = floorM - SAME_FLOOR_M / 2;
    if (at < 0) return 0;
    const below = this.slotAt((rect.x + (at % rect.w) + 0.5) * CELL_M, under, (rect.z + Math.floor(at / rect.w) + 0.5) * CELL_M), room = this.rooms[below - 1];
    return room && below !== slot && (room.volume.structure?.lowMm ?? 0) > volume.floorMm ? below : 0;
  }

  /** The number of the room at a place, 0 for none, as the shaders find it. `up`: for something that faces up. */
  slotAt(x: number, y: number, z: number, up = false): number {
    const cx = cellOf(x) - this.originX, cz = cellOf(z) - this.originZ, step = Math.floor((y - this.baseY) / HEIGHT_STEP_M);
    if (cx < 0 || cz < 0 || cx >= SIDE || cz >= SIDE || step < 0 || step >= MAP_WIDTH) return 0;
    const storey = (this.data[(TABLE_ROW * MAP_WIDTH + step) * 4] ?? 0) - 1;
    if (storey < 0) return 0;
    const at = ((Math.floor(storey / ACROSS) * SIDE + cz) * MAP_WIDTH + (storey % ACROSS) * SIDE + cx) * 4;
    const slot = (this.data[at] ?? 0) + 256 * (this.data[at + 1] ?? 0);
    const room = this.rooms[slot - 1];
    return room && y < (up ? room.shelfM : room.topM) ? slot : 0;
  }
}

/** The nearest place to `at` for the middle of the map that wastes none of it past the ends of the building. */
function within(at: number, from: number, to: number): number {
  const half = WIDE_M / 2;
  return to - from <= WIDE_M ? (from + to) / 2 : Math.max(from + half, Math.min(to - half, at));
}

/** The heights rooms have their floor at, lowest first. */
function floorsOf(volumes: readonly RoomVolume[]): number[] {
  const out: number[] = [];
  for (const mm of [...new Set(volumes.map(({ floorMm }) => floorMm))].sort((a, b) => a - b)) {
    if (out.length === 0 || mm * MM - (out[out.length - 1] ?? 0) >= SAME_FLOOR_M) out.push(mm * MM);
  }
  return out;
}

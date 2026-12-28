// SPDX-License-Identifier: Apache-2.0
/**
 * By lamplight, what goes from one room to another where they are open to each
 * other: a stair with no lamp gets its light from the lobby at its foot, and
 * nobody sees a line on the floor where one room ends and the next begins.
 */
import type { Color } from "three";
import { MM } from "./coords";
import { brighter } from "./room-lamps";
import type { MappedEdge, MappedRoom, RoomMap } from "./room-map";

/** The even light of a room by lamplight. */
export interface Lit {
  /** Its own lamps, lamps in rooms it is open to, or neither: then the rest says nothing. */
  from: "lamps" | "beside" | "none";
  readonly sky: Color;
  readonly ground: Color;
  /** What goes out of it through an opening, for each unit of that. */
  readonly passed: Color;
}

/** Of the light on them, walls, floor and ceiling keep this much. */
const KEPT = 0.5;
/** From room to room to room: what is left after this many is nothing one sees. */
const ROUNDS = 6;
/** On the line between two rooms it is nearly as bright as in the brighter one, which has its lamps close by. The rest is the darker one's. */
const OF_BRIGHTER = 0.8;
/** The change is felt this far into the darker room for each metre of the opening's size, metres at least and at most. */
const REACH = 1.5, REACH_LEAST_M = 1, REACH_MOST_M = 6;

const sizeOf = ({ wideM, highM }: MappedEdge): number => wideM * highM;

/** How far into the darker room one feels an opening, metres. */
const reachOf = (edge: MappedEdge): number => Math.min(REACH_MOST_M, Math.max(REACH_LEAST_M, REACH * Math.sqrt(sizeOf(edge))));

/** All of a room's surfaces, m². */
function surfaceOf({ volume, floorM }: MappedRoom): number {
  let round = 0;
  for (const outline of volume.outlines) for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length] ?? a;
    round += Math.hypot(b.x - a.x, b.y - a.y) * MM;
  }
  return 2 * volume.areaMm2 * MM * MM + round * (volume.topMm * MM - floorM);
}

/**
 * Light the rooms that have no lamp from those they are open to, and put on the
 * map what both rooms have on the line between them. `lights` are by the rooms'
 * numbers, and those with lamps are filled in.
 */
export function passLight(map: Pick<RoomMap, "rooms" | "edges" | "setMeeting">, lights: readonly Lit[], dayAbove: Color, dayBelow: Color): void {
  const { rooms, edges } = map;
  if (edges.length === 0) return;
  const beside = new Map<number, { readonly slot: number; readonly size: number }[]>();
  for (const edge of edges) for (const side of [0, 1] as const) {
    const list = beside.get(edge.slots[side]), one = { slot: edge.slots[side === 0 ? 1 : 0], size: sizeOf(edge) };
    if (list) list.push(one);
    else beside.set(edge.slots[side], [one]);
  }
  // Those next to a lit room first, then those next to them.
  const dark: number[] = [];
  const queue = [...beside.keys()].filter((slot) => lights[slot]?.from === "lamps");
  for (let i = 0; i < queue.length; i++) for (const { slot } of beside.get(queue[i] as number) ?? []) {
    const light = lights[slot];
    if (light?.from !== "none") continue;
    light.from = "beside";
    light.passed.setRGB(0, 0, 0);
    dark.push(slot);
    queue.push(slot);
  }
  // As much comes in as its surfaces keep and as goes out again.
  const kept = dark.map((slot) => surfaceOf(rooms[slot - 1] as MappedRoom) * KEPT);
  for (let round = 0; round < ROUNDS && dark.length > 0; round++) for (const [i, slot] of dark.entries()) {
    const { passed } = lights[slot] as Lit;
    let r = 0, g = 0, b = 0, out = kept[i] as number;
    for (const { slot: other, size } of beside.get(slot) ?? []) {
      const { passed: from } = lights[other] as Lit;
      r += from.r * size;
      g += from.g * size;
      b += from.b * size;
      out += size;
    }
    passed.setRGB(r / out, g / out, b / out);
  }
  for (const slot of dark) {
    const { sky, ground, passed } = lights[slot] as Lit;
    brighter(sky.copy(dayAbove), passed);
    brighter(ground.copy(dayBelow), passed);
  }
  for (const edge of edges) {
    const a = lights[edge.slots[0]], b = lights[edge.slots[1]];
    if (!edge.at || !a || !b || a.from === "none") continue;
    const first = strength(a) >= strength(b), [bright, dim] = first ? [a, b] : [b, a];
    const light = { sky: dim.sky.clone().lerp(bright.sky, OF_BRIGHTER), ground: dim.ground.clone().lerp(bright.ground, OF_BRIGHTER) };
    // The brighter one changes by less, over a shorter way: so it goes on as fast on both sides of the line, and that doesn't show either.
    const reach = reachOf(edge), short = (reach * (1 - OF_BRIGHTER)) / OF_BRIGHTER;
    map.setMeeting(edge.at[0], light, first ? short : reach);
    map.setMeeting(edge.at[1], light, first ? reach : short);
  }
}

const strength = ({ sky, ground }: Lit): number => sky.r + sky.g + sky.b + ground.r + ground.g + ground.b;

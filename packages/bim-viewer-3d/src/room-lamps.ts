// SPDX-License-Identifier: Apache-2.0
/**
 * How lamps light the room they hang in: how far one reaches, how strong it may
 * be, and the light the room's own surfaces give back.
 */
import type { Color } from "three";

/** What one lamp needs to say about itself, in scene metres. */
export interface RoomLamp {
  readonly pos: readonly [number, number, number];
  /** Height above the floor it lights. */
  readonly mountM: number;
  readonly intensity: number;
  readonly colorHex: number;
  /** Which lamps it flickers with. */
  readonly group: number;
}

/** The ceiling height the interior lamp limits were set for. */
const USUAL_MOUNT_M = 3;
/** Matches the falloff the lamps' spotlights use. */
export const LAMP_DECAY = 1.4;

/** Less light than this on a surface no longer shows, in the units of a lamp's intensity. */
const FADED = 0.35;
/** A lamp's light is let go this many of its heights away, so it stays in its own room and storey. */
const REACH_IN_HEIGHTS = 1.65;

/** How far a lamp's light goes: as far as it is strong enough to show, and no farther than its room. */
export function lampReachM(intensity: number, mountM: number): number {
  return Math.min((intensity / FADED) ** (1 / LAMP_DECAY), mountM * REACH_IN_HEIGHTS);
}

/**
 * How much stronger a lamp may be for hanging higher, never less than 1. The
 * limit is on how bright the floor gets, and a high lamp is a strong one.
 */
export function lampHeadroom(mountM: number, decay = LAMP_DECAY): number {
  return Math.max(1, mountM / USUAL_MOUNT_M) ** decay;
}

/** Lamps by where they are on plan, in any one unit, to ask which are near without going through them all. */
export class LampGrid<T> {
  private readonly cells = new Map<string, { readonly x: number; readonly z: number; readonly lamp: T }[]>();

  constructor(private readonly cell: number) {}

  add(x: number, z: number, lamp: T): void {
    const key = `${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`;
    const cell = this.cells.get(key);
    if (cell) cell.push({ x, z, lamp });
    else this.cells.set(key, [{ x, z, lamp }]);
  }

  /** Visits each lamp within `radius` on plan. Grows with the lamps that near, not with the model. */
  near(x: number, z: number, radius: number, visit: (lamp: T, distance: number) => void): void {
    const { cell } = this;
    for (let cx = Math.floor((x - radius) / cell); cx <= Math.floor((x + radius) / cell); cx++) {
      for (let cz = Math.floor((z - radius) / cell); cz <= Math.floor((z + radius) / cell); cz++) {
        for (const at of this.cells.get(`${cx},${cz}`) ?? []) {
          const d = Math.hypot(at.x - x, at.z - z);
          if (d <= radius) visit(at.lamp, d);
        }
      }
    }
  }
}

/** A lamp lights the air round someone this many times its height away. */
const ROOM_SPAN = 3;
const ROOM_SPAN_MAX_M = 30;
/**
 * What a room gives back for each unit of light its lamps put on the floor under
 * them: about a quarter of the light on the floor as a whole, as pale rooms do.
 */
const GIVEN_BACK = 0.07;
/** However many lamps there are, a room gives back less than this. The exposure is fixed, where an eye would adapt. */
const GIVEN_BACK_MOST = 2;
/** How much of a lamp's tint the eye gets used to in what the room gives back. The lamp's own light keeps all of it. */
const TINT_ADAPTED = 0.6;

/**
 * The light a room gives back round someone standing in it, written to `out`:
 * every lamp near them on their own storey, less the farther off. It fades in
 * and out as they walk, and doesn't change as they turn round.
 */
export function roomLight(lamps: LampGrid<RoomLamp>, eye: { readonly x: number; readonly y: number; readonly z: number }, levelOf: (group: number) => number, scratch: Color, out: Color): Color {
  out.setRGB(0, 0, 0);
  lamps.near(eye.x, eye.z, ROOM_SPAN_MAX_M, (lamp, away) => {
    const span = Math.min(ROOM_SPAN_MAX_M, lamp.mountM * ROOM_SPAN);
    if (away >= span) return;
    // On the storey the lamp lights, fading over a metre above it and below its floor.
    const over = eye.y - lamp.pos[1], under = lamp.pos[1] - lamp.mountM - eye.y;
    const storey = 1 - Math.min(1, Math.max(0, over, under));
    if (storey === 0) return;
    const near = (1 - (away / span) ** 2) ** 2;
    out.add(scratch.setHex(lamp.colorHex).multiplyScalar(lamp.intensity * lamp.mountM ** -LAMP_DECAY * near * storey * levelOf(lamp.group) * GIVEN_BACK));
  });
  // Toward a grey as light as it is, so warm lamps make a warm room and not an orange one.
  const grey = 0.2126 * out.r + 0.7152 * out.g + 0.0722 * out.b;
  out.lerp(scratch.setRGB(grey, grey, grey), TINT_ADAPTED);
  return out.multiplyScalar(1 / (1 + Math.max(out.r, out.g, out.b) / GIVEN_BACK_MOST));
}

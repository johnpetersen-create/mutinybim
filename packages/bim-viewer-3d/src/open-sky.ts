// SPDX-License-Identifier: Apache-2.0
/**
 * How much open sky is over someone walking: 1 outdoors, 0 deep inside. Asked
 * of whatever is over them, so a building needs no rooms or names for it.
 */
import * as THREE from "three";

/** Straight up, and leaning out four ways: near a big window or under an edge, some of the sky is still there. */
const WAYS = [[0, 1, 0], [0.7, 1, 0], [0, 1, 0.7], [-0.7, 1, 0], [0, 1, -0.7]].map(([x, y, z]) => new THREE.Vector3(x, y, z).normalize());
/** Higher than the ceiling of a hall. A bridge or a tree farther up leaves someone outdoors. */
const LOOK_UP_M = 40;
/** Look again after walking this far. */
const AGAIN_M2 = 0.6 ** 2;
/** Eyes take about this long to get used to going through a door. */
const SETTLE_S = 0.5;

export class OpenSky {
  private readonly from = new THREE.Vector3(Number.NaN, 0, 0);
  private readonly open = new Uint8Array(WAYS.length).fill(1);
  private next = WAYS.length;
  private aim = 1;
  private now = 1;
  private known = false;

  /** 0 to 1, eased. */
  get share(): number {
    return this.now;
  }

  /** The building or the walk is another one: find out afresh, without easing. */
  forget(): void {
    this.from.x = Number.NaN;
    this.next = WAYS.length;
    this.known = false;
  }

  /**
   * One frame. True when `share` moved. Asks at most one question of `covered`
   * a frame, and none while they stand still.
   */
  step(dt: number, eye: THREE.Vector3, covered: (way: THREE.Vector3, distance: number) => boolean): boolean {
    if (this.next >= WAYS.length && !(eye.distanceToSquared(this.from) < AGAIN_M2)) {
      this.from.copy(eye);
      this.next = 0;
    }
    // The first answer is wanted whole, before the first picture.
    do {
      const way = WAYS[this.next];
      if (!way) break;
      this.open[this.next++] = covered(way, LOOK_UP_M) ? 0 : 1;
      if (this.next === WAYS.length) this.aim = this.open.reduce((sum, one) => sum + one, 0) / WAYS.length;
    } while (!this.known);
    const before = this.now;
    this.now = this.known ? this.aim + (this.now - this.aim) * Math.exp(-dt / SETTLE_S) : this.aim;
    if (Math.abs(this.now - this.aim) < 0.005) this.now = this.aim;
    this.known = true;
    return this.now !== before;
  }
}

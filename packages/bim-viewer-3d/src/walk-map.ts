// SPDX-License-Identifier: Apache-2.0
import { walkMapAt, type ModelState, type Point3, type WalkMapFloor } from "@permitzip/bim-kernel";
import { sceneToPoint } from "./coords";
import type { GameWalkController } from "./game-walk";
import type { WalkTogether } from "./walk-together";

interface Pin {
  readonly connection: string;
  readonly name: string;
  readonly guest?: boolean;
  readonly at: Point3;
  readonly floor: WalkMapFloor | null;
}

export interface WalkMapFrame {
  readonly plan: WalkMapFloor | null;
  readonly at: Point3;
  /** Clockwise degrees from project north. */
  readonly heading: number;
  readonly others: readonly Pin[];
}

const samePlace = (a: Point3, b: Point3) => a.x === b.x && a.y === b.y && a.z === b.z;

/** Read after presence expires and before the rear camera moves away from the walker. */
export function followWalkMap(report: (frame: WalkMapFrame) => void) {
  let last: WalkMapFrame | undefined;
  let elapsed = Infinity;
  return (delta: number, model: ModelState | undefined, walk: GameWalkController, together: WalkTogether | null) => {
    elapsed += delta;
    if (elapsed < 1 / 20) return;
    elapsed = 0;
    const pose = walk.pose();
    if (!pose) return;
    const floor = (p: Point3) => model ? walkMapAt(model.elements, p.z) : null;
    const at = sceneToPoint(pose), heading = -pose.yaw * 180 / Math.PI;
    const plan = floor(at);
    const others: Pin[] = [];
    for (const { connection, name, feet } of together?.others() ?? []) {
      const point = sceneToPoint(feet);
      others.push({ connection, name, at: point, floor: floor(point), ...(together?.isGuest(connection) ? { guest: true } : {}) });
    }
    if (last && last.plan === plan && last.heading === heading && samePlace(at, last.at) &&
        last.others.length === others.length && others.every((p, i) => {
          const was = last?.others[i];
          return was && was.connection === p.connection && was.name === p.name && was.guest === p.guest && was.floor === p.floor && samePlace(p.at, was.at);
        })) return;
    last = { plan, at, heading, others };
    report(last);
  };
}

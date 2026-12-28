import { asElementId, type Vec2 } from "@permitzip/bim-kernel";
import { BRIDGE_CLASS, type BridgeAccessoryRecord, type BridgeAccessorySpec } from "../../src";
import type { Point } from "./scenery";

export const levelId = "landwasser-datum";
export const alignmentId = "albula";
export const radius = 100_000, halfLength = 71_000, pitch = 22_800, spring = -13_400;

/** Signed arc distance in mm from midspan. Positive offsets point into the curve. */
export function plan(s: number, offset = 0): Vec2 {
  const r = radius - offset;
  return { x: r * Math.sin(s / radius), y: radius - r * Math.cos(s / radius) };
}

function point(s: number, offset: number, z: number): Point {
  const { x, y } = plan(s, offset);
  return [x, y, z];
}

/** A bridge accessory stores its own mesh. Batch repeating details into one record per assembly. */
export class Detail {
  private readonly positionsMm: number[] = [];
  private readonly indices: number[] = [];

  private block(corners: Point[]) {
    const start = this.positionsMm.length / 3;
    for (const corner of corners) this.positionsMm.push(...corner);
    for (const [a, b, c, d] of [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]] as const) {
      this.indices.push(start + a, start + b, start + c, start + a, start + c, start + d);
    }
  }

  box(s0: number, s1: number, y0: number, y1: number, z0: number, z1: number) {
    this.block([z0, z1].flatMap(z => [point(s0, y0, z), point(s1, y0, z), point(s1, y1, z), point(s0, y1, z)]));
  }

  archRing(center: number) {
    for (const side of [-1, 1]) {
      for (let i = 0; i < 39; i++) {
        const a = (i + 0.017) * Math.PI / 39, b = (i + 0.983) * Math.PI / 39;
        const outer = i === 19 ? 11_400 : 11_140;
        const stone = (angle: number, r: number, y: number) =>
          point(center - r * Math.cos(angle), y, spring + r * Math.sin(angle));
        this.block([side * 2180 - 70, side * 2180 + 70].flatMap(y =>
          [stone(a, 9990, y), stone(a, outer, y), stone(b, outer, y), stone(b, 9990, y)]));
      }
    }
  }

  record(id: string, name: string, category: BridgeAccessorySpec["category"], material: string): BridgeAccessoryRecord {
    const extent = (axis: number) => {
      const values = this.positionsMm.filter((_, i) => i % 3 === axis);
      const lo = Math.min(...values), hi = Math.max(...values);
      return [(lo + hi) / 2, hi - lo] as const;
    };
    const [xMm, widthMm] = extent(0), [yMm, depthMm] = extent(1), [zMm, heightMm] = extent(2);
    return {
      id: asElementId(id), kind: "bridge.accessory", levelId, version: 1, authoredRev: {},
      classId: category === "parapet" ? BRIDGE_CLASS.railing : BRIDGE_CLASS.accessory,
      values: { "material.id": material },
      bridgeAccessory: { name, category, xMm, yMm, zMm, widthMm, depthMm, heightMm,
        mesh: { positionsMm: this.positionsMm, indices: this.indices } },
    };
  }
}

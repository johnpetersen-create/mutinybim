// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { ringBoxRadius, ringPoint, saddleChordErrorMm, type Ring } from "../src/routing/fittings/geometry";

it("bounds the projected rim between the twelve corners, up to the host equator", () => {
  // A 10-inch collar on a 12-inch duct. The planar sagitta misses the bend in the host.
  for (const offset of [0, 12.7, 25.4]) {
    const r: Ring = {
      shape: "round", center: { x: 0, y: 152.4, z: offset },
      a: { x: 0, y: 0, z: 127 }, b: { x: 127, y: 0, z: 0 },
      saddle: { normal: { x: 0, y: 1, z: 0 }, across: { x: 0, y: 0, z: 1 }, radius: 152.4, origin: { x: 0, y: 0, z: 0 } },
    };
    const step = Math.PI / 6, box = ringBoxRadius(r);
    let deviation = 0, depth = 0;
    for (let i = 0; i < 12; i++) {
      const a = ringPoint(r, i * step), b = ringPoint(r, (i + 1) * step);
      for (let j = 0; j <= 100; j++) {
        const t = j / 100;
        const p = ringPoint(r, (i + t) * step);
        deviation = Math.max(deviation, Math.abs(p.y - ((1 - t) * a.y + t * b.y)));
        depth = Math.max(depth, Math.abs(p.y - r.center.y));
      }
    }
    if (offset === 0) expect(deviation).toBeGreaterThan(127 * (1 - Math.cos(step / 2)));
    expect(deviation).toBeLessThanOrEqual(saddleChordErrorMm(r, 12) + 1e-6);
    expect(depth).toBeLessThanOrEqual(box.y + 1e-6);
  }
});

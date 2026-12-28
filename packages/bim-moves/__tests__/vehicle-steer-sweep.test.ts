// SPDX-License-Identifier: Apache-2.0
import { pt, type I } from "../src/geometry/steering/interval";
import { steerCos, steerEnvelope, steerSin, steerSweep } from "../src/geometry/steering/steer-sweep";
import type { DifferentialInput, SteerBody, SteerRect, SteerTwist } from "../src/geometry/steering/vehicle-steer-types";

// Exercise the shared engine directly, independent of any vehicle's wheel-to-twist conversion.
const body: SteerBody = { id: "body", rect: [-10, 10, -2, 2], yaw: pt(0) };
const yard = (...obstacles: SteerRect[]): DifferentialInput => ({
  kind: "differential", body: body.rect, wheelRadius: 50, track: 200,
  start: { x: 0, y: 0, yaw: 0 }, maxTurningDiameter: 5000, program: [],
  obstacles: obstacles.map((rect, i) => ({ id: "post-" + i, rect })),
});
const twist = (vx: number, vy: number, w: number, duration = 1, bodies: SteerBody[] = [body]): SteerTwist =>
  ({ vx: pt(vx), vy: pt(vy), w: pt(w), duration, bodies });
const contains = (range: I, n: number) => {
  expect(range[0]).toBeLessThanOrEqual(n);
  expect(range[1]).toBeGreaterThanOrEqual(n);
};

describe("constant body twists: continuous footprint vs. declared obstacles", () => {
  test("series encloses quarter-turn extrema and the exact 3-4-5 benchmark", () => {
    expect(steerSin(pt(0))).toEqual([0, 0]);
    expect(steerCos(pt(0))).toEqual([1, 1]);
    expect(steerCos([3, 4])[0]).toBe(-1);
    expect(steerSin([-2, -1])[0]).toBe(-1);
    expect(steerSin([700 * Math.PI, 701 * Math.PI])[1]).toBe(1);
    expect(steerCos([-5, 5])).toEqual([-1, 1]);
    const angle: I = [0.6435011087932843, 0.6435011087932845]; // atan(3/4)
    contains(steerSin(angle), 0.6);
    contains(steerCos(angle), 0.8);
  });

  test("a 0.001 mm obstruction missed by either parked pose and the midpoint is witnessed", () => {
    const t = twist(10000, 0, 0, 1, [{ ...body, rect: [-0.0005, 0.0005, -2, 2] }]);
    const y = yard([731.123, 731.124, -1, 1]);
    const proof = steerSweep(y, [t]);
    expect(proof.stop).toBe("contact");
    expect(proof.contact).toMatchObject({ segment: 0, body: "body", obstacle: "post-0" });
    expect(proof.contact!.at * 10000).toBeGreaterThan(731.1225);
    expect(proof.contact!.at * 10000).toBeLessThan(731.1245);
    let end = 0;
    for (const c of proof.cells) {
      expect(c.from).toBe(end);
      expect(c.to).toBeGreaterThan(c.from);
      end = c.to;
    }
    expect(end * 10000).toBeLessThan(731.1225);
    expect(end * 10000).toBeGreaterThan(731);
    expect(steerSweep(y, [t])).toEqual(proof);
  });

  test("crossed bars intersect without any embedded corner", () => {
    const proof = steerSweep(yard([-1, 1, -30, 30]), [twist(0, 0, 0)]);
    expect(proof.contact?.at).toBe(0);
    expect(proof.cells).toHaveLength(0);
  });

  test("a rotated rectangle separates on its short axis even when world AABBs overlap", () => {
    const y = { ...yard([5, 6, -6, -5]), start: { x: 0, y: 0, yaw: Math.PI / 4 } };
    expect(steerSweep(y, [twist(0, 0, 0)]).stop).toBeNull();
  });

  test("an exact touch is not clearance or a penetration; no progress past a gap", () => {
    const y = yard([-1, 1, 2, 3]);
    const touch = steerSweep(y, [twist(0, 0, 0)]);
    expect(touch).toEqual({ cells: [], contact: null, stop: "sweep-unresolved" });
    const later = steerSweep(y, [twist(0, 0, 0), twist(0, 4, 0)]);
    expect(later.cells).toEqual([]);
    expect(later.contact?.segment).toBe(1);
  });

  test("arc with lateral velocity feeds the next step in the final body frame", () => {
    // Benchmark: Lynch & Park, Modern Robotics §13.4, planar body twist exponential.
    // https://modernrobotics.northwestern.edu/nu-gm-book-resource/13-4-odometry/
    // exp(v,w): local translation (vx−vy, vx+vy)/w after π/2.
    // Turning the frame by π/2 gives (−1400,600), heading π. Then translate left.
    const y = { ...yard([-1601, -1599, 599, 601]), start: { x: 0, y: 0, yaw: Math.PI / 2 } };
    const p = steerSweep(y, [twist(500, 200, 0.5, Math.PI), twist(400, 0, 0)]);
    expect(p.contact).toMatchObject({ segment: 1, at: 0.5 });
    expect(p.cells.filter(c => c.segment === 0).at(-1)?.to).toBe(Math.PI);
  });

  test("rear body sweeps about the shared pivot; changing its yaw is not a rigid continuation", () => {
    const rear: SteerBody = { id: "rear", rect: [-220, -180, -3, 3], yaw: pt(Math.PI / 8) };
    const spin = twist(0, 0, Math.PI / 2, 1, [body, rear]);
    const y = yard([-143, -140, -143, -140]);
    expect(steerSweep(y, [spin]).contact).toMatchObject({ body: "rear", at: 0.25 });
    const bad = steerSweep(yard(), [spin, { ...spin, bodies: [body, { ...rear, yaw: pt(0) }] }]);
    expect(bad.stop).toBe("sweep-unresolved");
    expect(bad.cells).toEqual([{ segment: 0, from: 0, to: 1, state: "clear" }]);
  });

  test("sinc limit covers a tiny yaw interval crossing zero, not a division by zero", () => {
    const t = { ...twist(-100, -10, 0), w: [-1e-15, 1e-15] as const };
    const y = yard([10.0001, 11, -1, 1]);
    const proof = steerSweep(y, [t]);
    expect(proof.stop).toBeNull();
    const [l, r, b, u] = steerEnvelope(y, [t], proof.cells)[0]![0]!.rect;
    contains([l, r], -110); contains([l, r], 10);
    contains([b, u], -12); contains([b, u], 2);
    expect(r - l).toBeLessThan(120.00001);
    expect(u - b).toBeLessThan(14.00001);
  });

  test("every accepted cell bounds all four corners on an independent circular trajectory", () => {
    // Constant forward speed v, clockwise yaw rate −1: centre (0, −v),
    // p(t) = (v sin(t), v(cos(t)−1)). The centre post never touches.
    const y = yard([-5, 5, -105, -95]);
    const t = twist(100, 0, -1, 2 * Math.PI);
    const proof = steerSweep(y, [t]);
    expect(proof.stop).toBeNull();
    expect(proof.cells.length).toBeGreaterThan(1);
    const boxes = steerEnvelope(y, [t], proof.cells);
    for (const [i, { from, to }] of proof.cells.entries()) {
      const [l, r, b, h] = boxes[i]![0]!.rect;
      for (const q of [from, (from + to) / 2, to]) {
        const c = Math.cos(q), s = Math.sin(q);
        for (const x of [-10, 10]) for (const z of [-2, 2]) {
          contains([l, r], (100 + z) * s + x * c);
          contains([b, h], (100 + z) * c - 100 - x * s);
        }
      }
    }
  });

  test("invalid and excessive programs stop conservatively", () => {
    const t = twist(1, 1, 0);
    expect(steerSweep(yard(), [{ ...t, vx: [0, Infinity] }]).stop).toBe("sweep-unresolved");
    expect(steerSweep(yard(), [{ ...t, bodies: [body, body] }]).stop).toBe("sweep-unresolved");
    expect(steerSweep(yard(), [{ ...t, bodies: [] }]).stop).toBe("sweep-unresolved");
    expect(steerSweep(yard([0, 0, 2, 3]), [t]).stop).toBe("sweep-unresolved");
    expect(steerSweep(yard(...Array<SteerRect>(129).fill(body.rect)), [t]).stop).toBe("sweep-budget");
    expect(steerSweep(yard(), Array<SteerTwist>(65).fill(t)).stop).toBe("sweep-budget");
    const exhausted = steerSweep(yard(), [t, twist(0, 0, 5000)]);
    expect(exhausted.stop).toBe("sweep-budget");
    expect(exhausted.cells).toEqual([{ segment: 0, from: 0, to: 1, state: "clear" }]);
  });
});

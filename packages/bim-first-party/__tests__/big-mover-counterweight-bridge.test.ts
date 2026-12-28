// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The bascule bridge: its rope keeps one length at every angle, its links stay on their pins, nothing passes through
 * anything else, and a person can walk over it. The positions come from the part's own joints. What they should be is
 * worked out here another way.
 */
import { applyMat4, type SolidEngine, type TriangleMesh } from "@permitzip/bim-geometry";
import { interactionAction, isPartModel3, movedByHand, partBodyPoses, PartPlay, partTypeIssues, type ParamValue, type ResolvedBody } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { BIG_MOVER_COUNTERWEIGHT_BRIDGE as BRIDGE, bigMoverCounterweightBridgeType } from "../src/seed/big-mover-counterweight-bridge";

type P2 = readonly [y: number, z: number];
type P3 = readonly [x: number, y: number, z: number];

const type = bigMoverCounterweightBridgeType();
const RAD = Math.PI / 180;
// Written out again from the drawing, so a slip in the part's own sizes shows: the hinge, the leaf's rope pin with the leaf down, the sheave and the rope.
const HINGE: P2 = [0, 420], TIP: P2 = [6000, 420], SHEAVE: P2 = [-1000, 8420], R = 350, ROPE_X = 1400;
const ANGLES = Array.from({ length: 141 }, (_, i) => i / 2);

function must<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new Error(`no ${what}`);
  return value;
}
const posed = (values: Readonly<Record<string, ParamValue>>) => new Map(partBodyPoses(type, values).map((body) => [body.id, body]));
const placeOf = (bodies: ReadonlyMap<string, ResolvedBody>, id: string, [x, y, z]: P3): P3 => applyMat4(must(bodies.get(id), id).transform, [x, y, z]);
const apart = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const turned = ([y, z]: P2, deg: number): P2 => {
  const [dy, dz] = [y - HINGE[0], z - HINGE[1]];
  return [HINGE[0] + dy * Math.cos(deg * RAD) - dz * Math.sin(deg * RAD), HINGE[1] + dy * Math.sin(deg * RAD) + dz * Math.cos(deg * RAD)];
};
/** Where a taut rope from `from` first touches the top of the sheave, found by halving: the point whose radius is square to the rope. */
function touches(from: P2): { readonly at: P2; readonly rad: number } {
  const at = (rad: number): P2 => [SHEAVE[0] + R * Math.cos(rad), SHEAVE[1] + R * Math.sin(rad)];
  const square = (rad: number) => (from[0] - at(rad)[0]) * Math.cos(rad) + (from[1] - at(rad)[1]) * Math.sin(rad);
  let [low, high] = [0, Math.PI / 2];
  if (square(low) < 0 || square(high) > 0) throw new Error("the rope touches the front of the sheave, above its middle");
  for (let i = 0; i < 80; i++) {
    const middle = (low + high) / 2;
    if (square(middle) > 0) low = middle;
    else high = middle;
  }
  return { at: at(low), rad: low };
}

it("is a part with nothing wrong", () => {
  expect(partTypeIssues(type)).toEqual([]);
});

it("reaches both ends of every control", () => {
  expect(type.instanceParams.filter((p) => p.kind === "angle").map(({ name, min, max }) => ({ param: name, min, max }))).toEqual(BRIDGE.controls.map(({ param, min, max }) => ({ param, min, max })));
  for (const { param, min, max } of BRIDGE.controls) for (const value of [min, max]) expect(() => partBodyPoses(type, { [param]: value })).not.toThrow();
  // The angles the leaf really stands at, from where its rope pin is.
  for (const deg of [0, 70]) {
    const [, y, z] = placeOf(posed({ raise: deg }), "leaf", [ROPE_X, ...TIP]);
    expect(Math.atan2(z - HINGE[1], y - HINGE[0]) / RAD).toBeCloseTo(deg, 6);
  }
});

it("goes up and down by either lever, and by the handwheel a step at a time", () => {
  const part = { definition: type, values: {} };
  const play = new PartPlay((id) => (id === "bridge" ? part : null), () => ["bridge"]);
  const settle = () => {
    for (let i = 0; i < 400; i++) play.step(0.05);
    return play.valuesOf("bridge");
  };
  expect(play.use("bridge", "lever_near")).toBe(true);
  expect(settle()).toMatchObject({ raise: 70 });
  expect(play.use("bridge", "lever_far")).toBe(true);
  expect(settle()).toMatchObject({ raise: 0 });
  expect(play.use("bridge", "wheel")).toBe(true);
  expect(settle()).toMatchObject({ raise: 5 });
  // However it got there, a lever says what it will do next, and does it.
  const says = () => {
    const use = must(type.interactions?.find(({ id }) => id === "lever_near"), "near lever");
    return interactionAction(use, play.stateIndex("bridge", use));
  };
  expect(play.use("bridge", "wheel", 70)).toBe(true);
  expect(settle()).toMatchObject({ raise: 70 });
  expect(says()).toBe("Lower the bridge");
  expect(play.use("bridge", "lever_near")).toBe(true);
  expect(settle()).toMatchObject({ raise: 0 });
  expect(says()).toBe("Raise the bridge");
  expect(play.use("bridge", "wheel", 70)).toBe(true);
  settle();
  expect(play.use("bridge", "wheel", 0)).toBe(true);
  expect(settle()).toMatchObject({ raise: 0 });
  expect(says()).toBe("Raise the bridge");
});

it("leans both levers with the leaf, 28 degrees each way", () => {
  // A lever's pivot is 1,270 up, and its knob 380 over that.
  for (const [raise, lean] of [[0, 28], [35, 0], [70, -28]] as const) for (const [id, y] of [["lever_near", -2250], ["lever_far", 6950]] as const) {
    const [, knobY, knobZ] = placeOf(posed({ raise }), id, [-780, y, 1650]);
    expect(knobY).toBeCloseTo(y - 380 * Math.sin(lean * RAD), 3);
    expect(knobZ).toBeCloseTo(1270 + 380 * Math.cos(lean * RAD), 3);
  }
});

it("stops for whoever pulled a lever", () => {
  for (const lever of ["lever_near", "lever_far"]) {
    const play = new PartPlay((id) => (id === "bridge" ? { definition: type, values: {} } : null), () => ["bridge"]);
    play.use("bridge", lever);
    // A walk doesn't stop what a person's own hand moves. It says so by the use that is moving the bridge.
    const held: boolean[] = [];
    for (let i = 0; i < 200; i++) play.step(0.1, undefined, (_, by) => {
      held.push(by.trigger === "use" && movedByHand(type, play.valuesOf("bridge"), by));
      return i < 50 ? 1 : 0;
    });
    expect([lever, held.length, held.includes(true)]).toEqual([lever, 200, false]);
  }
});

it("keeps the rope on its pin and on its sheave, and one length, at every half degree", () => {
  const model = type.model && isPartModel3(type.model) ? type.model : null;
  const eye = must(model?.closures[0], "closure");
  if (eye.kind !== "coincident") throw new Error("the rope ends on a pin");
  const drawnEye: P3 = [Number(eye.a.at.x), Number(eye.a.at.y), Number(eye.a.at.z)];
  const lengths: number[] = [];
  const weights: number[] = [];
  for (const raise of ANGLES) {
    const bodies = posed({ raise });
    const tip = turned(TIP, raise), touch = touches(tip);
    const near = (seen: P3, should: P2) => expect(apart([seen[1], seen[2]], should)).toBeLessThan(0.01);
    // The leaf's pin is where a 6 m leaf puts it, and the rope's eye is on it.
    near(placeOf(bodies, "leaf", [ROPE_X, ...TIP]), tip);
    near(placeOf(bodies, "rope_end", drawnEye), tip);
    // The rope leaves the sheave square to its radius. It is drawn level, off the top of the sheave.
    const leaves = placeOf(bodies, "rope_fall", [ROPE_X, SHEAVE[0], SHEAVE[1] + R]);
    near(leaves, touch.at);
    // The hanger, from where it is drawn with the leaf down.
    const [, , hanger] = placeOf(bodies, "weight", [ROPE_X, SHEAVE[0] - R, BRIDGE.weight.hangerMm]);
    weights.push(hanger);
    lengths.push(apart([leaves[1], leaves[2]], tip) + R * (Math.PI - touch.rad) + (SHEAVE[1] - hanger));
  }
  for (const length of lengths) expect(Math.abs(length - BRIDGE.ropeLengthMm)).toBeLessThan(0.01);
  // The weight only ever goes down as the leaf goes up.
  for (let i = 1; i < weights.length; i++) expect(must(weights[i], "weight")).toBeLessThan(must(weights[i - 1], "weight"));
});

it("draws the rope whole: each length laps the next, and none runs past its ends", async () => {
  const engine = await nodeManifoldEngine();
  for (const raise of ANGLES.filter((_, i) => i % 10 === 0)) {
    const bodies = posed({ raise });
    const span = (id: string, along: P3, from: P3) => {
      const body = must(bodies.get(id), id);
      const steps = body.program.steps.filter((step) => step.id.startsWith("rope_") && step.id.endsWith("_right") && !step.id.includes("arc") && !step.id.includes("eye"));
      const { positions } = engine.evaluate({ ...body.program, steps });
      const reach = Array.from({ length: positions.length / 3 }, (_, i) => {
        const p = applyMat4(body.transform, [positions[3 * i] ?? 0, positions[3 * i + 1] ?? 0, positions[3 * i + 2] ?? 0]);
        return (p[0] - from[0]) * along[0] + (p[1] - from[1]) * along[1] + (p[2] - from[2]) * along[2];
      });
      return [Math.min(...reach), Math.max(...reach)] as const;
    };
    const covers = (spans: (readonly [number, number])[], length: number) => {
      spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      expect(Math.abs(must(spans[0], "first")[0])).toBeLessThan(0.01);
      for (let i = 1; i < spans.length; i++) expect(must(spans[i], "next")[0]).toBeLessThan(must(spans[i - 1], "last")[1] - 50);
      expect(Math.max(...spans.map(([, end]) => end))).toBeLessThan(length + 0.01);
      expect(Math.max(...spans.map(([, end]) => end))).toBeGreaterThan(length - 61);
    };
    const tip = turned(TIP, raise), { at } = touches(tip), long = apart(at, tip);
    const way: P3 = [0, (tip[0] - at[0]) / long, (tip[1] - at[1]) / long];
    covers(["rope_fall", "rope_middle", "rope_end"].map((id) => span(id, way, [ROPE_X, ...at])), long);
    const hanger = placeOf(bodies, "weight", [ROPE_X, SHEAVE[0] - R, BRIDGE.weight.hangerMm])[2];
    covers(["ground", ...[1, 2, 3, 4, 5].map((i) => `rope_drop_${i}`), "weight"].map((id) => span(id, [0, 0, -1], [ROPE_X, SHEAVE[0] - R, SHEAVE[1]])), SHEAVE[1] - hanger);
  }
});

it("brings the weight down 6,828 mm for 70 degrees of leaf, and stops short of its buffer", () => {
  // By hand. Measured from the middle of the sheave, the rope's pin is at y 7,000, z -8,000 with the leaf down, and at
  // y 6,000 cos 70 + 1,000 = 3,052.1, z 6,000 sin 70 - 8,000 = -2,361.8 with it up. Take the sheave's radius off:
  //   straight rope, down: sqrt(7,000^2 + 8,000^2 - 350^2) = 10,624.4. Up: sqrt(3,052.1^2 + 2,361.8^2 - 350^2) = 3,843.3.
  // It touches the sheave this far above level: down -48.81 + 88.11 = 39.30 deg, up -37.73 + 84.80 = 47.06 deg, so 7.76 deg
  // less of it lies on the sheave: 350 x 7.76 x pi / 180 = 47.4.
  // What the leaf lets go the weight takes: 10,624.4 - 3,843.3 + 47.4 = 6,828.5.
  const height = (raise: number) => placeOf(posed({ raise }), "weight", [ROPE_X, SHEAVE[0] - R, BRIDGE.weight.hangerMm])[2];
  expect(height(0) - height(70)).toBeCloseTo(6828.5, 0);
  expect(BRIDGE.weight.travelMm).toBeCloseTo(6828.5, 0);
  // Drawn 7,020 up, over a buffer 100 high.
  const { bottomMm, bufferMm } = BRIDGE.weight;
  expect([bottomMm, bufferMm]).toEqual([7020, 100]);
  expect(bottomMm - 6828.5 - bufferMm).toBeGreaterThan(90);
});

describe("its solids", () => {
  let engine: SolidEngine;
  /** Each body without its rope, then each body's rope: the rope is drawn as lengths that lap, so only rope may be inside rope. */
  const drawn: { readonly id: string; readonly rope: boolean; readonly mesh: TriangleMesh }[] = [];
  const isRope = ({ id }: { readonly id: string }) => id.startsWith("rope_");
  beforeAll(async () => {
    engine = await nodeManifoldEngine();
    for (const { id, program } of partBodyPoses(type, {})) for (const rope of [false, true]) {
      const steps = program.steps.filter((step) => isRope(step) === rope);
      if (steps.length > 0) drawn.push({ id, rope, mesh: engine.evaluate({ ...program, steps }) });
    }
  }, 60_000);

  /** Six times the volume inside, by adding up a tetrahedron for each face. */
  const volume = ({ positions, indices }: TriangleMesh) => {
    let six = 0;
    const p = (i: number, k: number) => positions[(indices[i] ?? 0) * 3 + k] ?? 0;
    for (let i = 0; i < indices.length; i += 3) {
      six += p(i, 0) * (p(i + 1, 1) * p(i + 2, 2) - p(i + 1, 2) * p(i + 2, 1)) - p(i, 1) * (p(i + 1, 0) * p(i + 2, 2) - p(i + 1, 2) * p(i + 2, 0)) + p(i, 2) * (p(i + 1, 0) * p(i + 2, 1) - p(i + 1, 1) * p(i + 2, 0));
    }
    return Math.abs(six) / 6;
  };

  it.each([0, 17.5, 35, 52.5, 70])("pass through nothing with the leaf at %s degrees", (raise) => {
    const bodies = posed({ raise });
    const through = drawn.flatMap((a, i) => drawn.slice(i + 1).flatMap((b) => {
      if (a.id === b.id || (a.rope && b.rope)) return [];
      const mm3 = volume(engine.evaluate({ circularSegments: 48, steps: [
        { id: "a", operation: "join", op: { kind: "mesh", ...a.mesh }, transform: must(bodies.get(a.id), a.id).transform },
        { id: "b", operation: "intersect", op: { kind: "mesh", ...b.mesh }, transform: must(bodies.get(b.id), b.id).transform },
      ] }));
      return mm3 > 1 ? [`${a.id}${a.rope ? " rope" : ""} and ${b.id}${b.rope ? " rope" : ""}: ${Math.round(mm3)} mm3`] : [];
    }));
    expect(through).toEqual([]);
  }, 120_000);

  it("would be caught passing through something", () => {
    // The leaf turned 10 degrees the wrong way is in the seat it rests on.
    const [leaf, ground] = ["leaf", "ground"].map((id) => must(drawn.find((d) => d.id === id && !d.rope), id));
    const down: [number, number] = [Math.cos(-10 * RAD), Math.sin(-10 * RAD)];
    const transform = [1, 0, 0, 0, 0, down[0], down[1], 0, 0, -down[1], down[0], 0, 0, HINGE[1] * down[1], HINGE[1] * (1 - down[0]), 1] as const;
    const steps = [
      { id: "ground", operation: "join", op: { kind: "mesh", ...must(ground, "ground").mesh } },
      { id: "leaf", operation: "intersect", op: { kind: "mesh", ...must(leaf, "leaf").mesh }, transform },
    ] as const;
    expect(volume(engine.evaluate({ circularSegments: 48, steps }))).toBeGreaterThan(1e6);
  });

  it("carry a person from ramp to ramp with the leaf down, and leave a gap with it up", () => {
    const { min, max } = BRIDGE.footprint;
    /** The highest floor under a walker's head at a point on the way over. */
    const floors = (raise: number, x: number) => {
      const triangles: P3[][] = [];
      const bodies = posed({ raise });
      for (const { id, mesh } of drawn) {
        const { transform } = must(bodies.get(id), id);
        const corner = (i: number): P3 => {
          const at = (mesh.indices[i] ?? 0) * 3;
          return applyMat4(transform, [mesh.positions[at] ?? 0, mesh.positions[at + 1] ?? 0, mesh.positions[at + 2] ?? 0]);
        };
        for (let i = 0; i < mesh.indices.length; i += 3) {
          const face = [corner(i), corner(i + 1), corner(i + 2)];
          if (Math.min(...face.map((p) => p[0])) <= x && Math.max(...face.map((p) => p[0])) >= x) triangles.push(face);
        }
      }
      return (y: number) => {
        let top = 0;
        for (const [a, b, c] of triangles) {
          if (!a || !b || !c) continue;
          const twice = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
          if (Math.abs(twice) < 1e-6) continue;
          const v = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / twice, w = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / twice;
          if (v < 0 || w < 0 || v + w > 1) continue;
          const z = a[2] + v * (b[2] - a[2]) + w * (c[2] - a[2]);
          if (z < 2400) top = Math.max(top, z);
        }
        return top;
      };
    };
    // As wide as a shoe is short: it spans the joints between planks.
    const under = (floor: (y: number) => number, y: number) => Math.max(...[-20, -10, 0, 10, 20].map((d) => floor(y + d)));
    const ys = Array.from({ length: Math.floor((max[1] - min[1] - 100) / 50) }, (_, i) => min[1] + 50 + 50 * i);
    for (const x of [-600.5, 0.5, 600.5]) {
      const floor = floors(0, x), heights = ys.map((y) => under(floor, y));
      for (let i = 1; i < heights.length; i++) expect(Math.abs(must(heights[i], "floor") - must(heights[i - 1], "floor"))).toBeLessThan(25);
      // The deck is 500 up, and the yellow line painted on the bank is 3 more.
      expect(Math.max(...heights)).toBeCloseTo(503, 1);
    }
    expect(under(floors(70, 0.5), 4000)).toBeLessThan(60);
  }, 60_000);

  it("stay inside the footprint it gives, up and down", () => {
    const { min, max } = BRIDGE.footprint;
    for (const raise of [0, 35, 70]) for (const { id, mesh } of drawn) {
      const { transform } = must(posed({ raise }).get(id), id);
      for (let i = 0; i < mesh.positions.length; i += 3) {
        const [x, y, z] = applyMat4(transform, [mesh.positions[i] ?? 0, mesh.positions[i + 1] ?? 0, mesh.positions[i + 2] ?? 0]);
        if (x < min[0] - 0.01 || x > max[0] + 0.01 || y < min[1] - 0.01 || y > max[1] + 0.01 || z < -0.01 || z > BRIDGE.heightMm + 0.01) throw new Error(`${id} is outside at ${[x, y, z].map(Math.round).join(", ")}`);
      }
    }
  });
});

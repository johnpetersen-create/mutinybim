/**
 * @jest-environment node
 *
 * The big hangar door: six leaves on three floor tracks, one control. The numbers here are read off the machine as
 * drawn and worked again with plain arithmetic, so a wrong joint formula can't agree with itself.
 */
import { applyMat4, MeshCache, type Mat4Tuple, type SolidEngine, type SolidOp, type TriangleMesh } from "@permitzip/bim-geometry";
import { movedByHand, PartPlay, partBodyMeshes, partBodyPoses, partTypeDefinitionSchema, partTypeIssues, setPartMeshProvider, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { HANGAR_DOOR, hangarDoorType } from "../src/seed/big-mover-hangar-door";
import { playable } from "../src/seed/showcase-playable-parts";

/** Every link has to stay within this of its pin, millimetres. */
const PIN_MM = 0.01;
const TRAVEL = 6300;
const SIDES = [["left", -1], ["right", 1]] as const;
const LEAVES = ["lead", "middle", "outer"] as const;
/** Each leaf's track, across the door. */
const TRACK = { lead: -300, middle: 0, outer: 300 } as const;
const AXLE = { x: 850, z: 200, radius: 150 } as const;
const RAIL_TOP = 50;
const PULLEY = { x: 1120, radius: 100 } as const;
const BELT = { middle: 5925, outer: 5845 } as const;
/** From the middle of a leaf to the clamp it holds a neighbor's belt with, outward. `post`: the frame's own. */
const CLAMP = { lead: 1050, middle: 1050, outer: -1050, post: 6510 } as const;
const STEPS = Array.from({ length: 127 }, (_, i) => i * 50);

let door: PartTypeDefinition;
let engine: SolidEngine;
beforeAll(async () => {
  engine = await nodeManifoldEngine();
  setPartMeshProvider(new MeshCache(engine));
  door = hangarDoorType();
});
afterAll(() => setPartMeshProvider(null));

function posed(open: number) {
  const places = new Map(partBodyPoses(door, { open }).map(({ id, transform }) => [id, transform]));
  return (id: string): Mat4Tuple => {
    const place = places.get(id);
    if (!place) throw new Error(`the door has no ${id}`);
    return place;
  };
}
const xOf = (place: Mat4Tuple) => applyMat4(place, [0, 0, 0])[0];
/** How far it has turned about y or z, degrees, 0 to 360: from where it takes a point off its axis. */
function turned(place: Mat4Tuple, about: "y" | "z"): number {
  const [o, p] = [applyMat4(place, [0, 0, 0]), applyMat4(place, [1, 0, 0])];
  const [dx, dy, dz] = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  return ((about === "y" ? Math.atan2(-dz, dx) : Math.atan2(dy, dx)) * 180) / Math.PI;
}
/** What is left of an angle after whole turns, degrees either side of 0. */
const leftOver = (deg: number) => deg - 360 * Math.round(deg / 360);

describe("a big hangar door", () => {
  it("is a part type with no issues", () => {
    expect(partTypeIssues(door)).toEqual([]);
    expect(partTypeDefinitionSchema.safeParse(door).success).toBe(true);
  });

  it("opens and shuts all the way, by either button and by either lead leaf", () => {
    for (const use of ["open_front", "open_back", "open_left", "open_right"]) {
      const play = new PartPlay((id) => (id === "door" ? { definition: door, values: {} } : null), () => ["door"]);
      expect(play.use("door", use)).toBe(true);
      for (let i = 0; i < 200; i++) play.step(0.1);
      expect(play.valuesOf("door")["open"]).toBe(TRAVEL);
      expect(play.use("door", use)).toBe(true);
      for (let i = 0; i < 200; i++) play.step(0.1);
      expect(play.valuesOf("door")["open"]).toBe(0);
    }
    expect(HANGAR_DOOR.controls).toEqual([expect.objectContaining({ param: "open", min: 0, max: TRAVEL })]);
  });

  it("stops for whoever shut it, by a button or by a lead leaf", () => {
    // A walk doesn't stop what a person's own hand moves. It says so by the use that is moving the door.
    for (const use of ["open_front", "open_back", "open_left", "open_right"]) {
      const play = new PartPlay((id) => (id === "door" ? { definition: door, values: { open: TRAVEL } } : null), () => ["door"]);
      play.use("door", use);
      const held: boolean[] = [];
      for (let i = 0; i < 200; i++) play.step(0.1, undefined, (_, by) => {
        held.push(by.trigger === "use" && movedByHand(door, play.valuesOf("door"), by));
        return i < 50 ? 1 : 0;
      });
      expect([use, held.length, held.includes(true)]).toEqual([use, 200, false]);
      expect(play.valuesOf("door")["open"]).toBeGreaterThan(1000);
    }
  });

  it("answers a button elsewhere that has the same link value, and no other", () => {
    const button = playable("Far button", [{ name: "link", label: "Works with", kind: "text" }], [{ id: "post", plan: 90, z: [0, 1000] }], [], [{ id: "press", name: "Far button", trigger: "use", signal: "link" }]);
    for (const [link, goes] of [["hangar", TRAVEL], ["something else", 0]] as const) {
      const parts: Record<string, { definition: PartTypeDefinition; values: Record<string, string> }> = { door: { definition: door, values: { [HANGAR_DOOR.link]: "hangar" } }, button: { definition: button, values: { link } } };
      const play = new PartPlay((id) => parts[id] ?? null, () => Object.keys(parts));
      play.use("button", "press");
      for (let i = 0; i < 200; i++) play.step(0.1);
      expect(play.valuesOf("door")["open"] ?? 0).toBe(goes);
    }
  });

  it("moves its leaves 3 to 2 to 1, the two halves alike", () => {
    // Shut, neighbors overlap by 400, so with leaves 2500 wide their middles are 2100 apart. Open, all three are level.
    for (const open of STEPS) {
      const at = posed(open);
      for (const [side, s] of SIDES) {
        const [lead, middle, outer] = LEAVES.map((leaf) => s * xOf(at(`${leaf}_${side}`)));
        expect(lead).toBeCloseTo(1260 + open, 6);
        expect(middle).toBeCloseTo(3360 + (open * 2) / 3, 6);
        expect(outer).toBeCloseTo(5460 + open / 3, 6);
      }
    }
    const open = posed(TRAVEL);
    for (const [side, s] of SIDES) for (const leaf of LEAVES) expect(s * xOf(open(`${leaf}_${side}`))).toBeCloseTo(7560, 6);
  });

  it("keeps every wheel on its axle and on its rail, rolling and never sliding", () => {
    for (const open of STEPS) {
      const [now, shut] = [posed(open), posed(0)];
      for (const [side] of SIDES) for (const leaf of LEAVES) for (const [end, e] of SIDES) {
        const wheel = `${leaf}_${side}_wheel_${end}`;
        const pin = [e * AXLE.x, TRACK[leaf], AXLE.z] as const;
        const [hub, axle] = [applyMat4(now(wheel), pin), applyMat4(now(`${leaf}_${side}`), pin)];
        expect(Math.hypot(hub[0] - axle[0], hub[1] - axle[1], hub[2] - axle[2])).toBeLessThan(PIN_MM);
        expect(Math.abs(hub[2] - AXLE.radius - RAIL_TOP)).toBeLessThan(PIN_MM);
        // Arc rolled out against ground covered, over the last bit of a turn.
        const ground = xOf(now(`${leaf}_${side}`)) - xOf(shut(`${leaf}_${side}`));
        const slip = leftOver(turned(now(wheel), "y") - (ground / AXLE.radius) * (180 / Math.PI));
        expect(Math.abs((slip * Math.PI) / 180) * AXLE.radius).toBeLessThan(PIN_MM);
      }
    }
  });

  it("keeps every belt on its pulleys and every clamp on its belt", () => {
    for (const open of STEPS) {
      const [now, shut] = [posed(open), posed(0)];
      for (const [side, s] of SIDES) {
        const still: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        const holds = [
          { leaf: "middle", front: { place: (at: typeof now) => at(`lead_${side}`), x: CLAMP.lead }, back: { place: (at: typeof now) => at(`outer_${side}`), x: CLAMP.outer } },
          { leaf: "outer", front: { place: (at: typeof now) => at(`middle_${side}`), x: CLAMP.middle }, back: { place: () => still, x: CLAMP.post } },
        ] as const;
        for (const { leaf, front, back } of holds) {
          const carrier = `${leaf}_${side}`;
          const y = TRACK[leaf], z = BELT[leaf];
          // Where a clamp is along the leaf that carries the belt.
          const along = (at: typeof now, held: typeof front | typeof back) => applyMat4(held.place(at), [s * held.x, 0, 0])[0] - xOf(at(carrier));
          for (const held of [front, back]) {
            const p = applyMat4(held.place(now), [0, y, z]);
            const run = applyMat4(now(carrier), [0, y, z]);
            expect(Math.hypot(p[1] - run[1], p[2] - run[2])).toBeLessThan(PIN_MM);
            expect(Math.abs(along(now, held))).toBeLessThan(PULLEY.x - 35);
          }
          // One side of the belt goes out as far as the other comes in, so its length never changes.
          const [out, back2] = [along(now, front) - along(shut, front), along(now, back) - along(shut, back)];
          expect(Math.abs(out + back2)).toBeLessThan(PIN_MM);
          for (const [end, e] of SIDES) {
            const pulley = `${leaf}_${side}_pulley_${end}`;
            const pin = [e * PULLEY.x, y, z] as const;
            const [hub, axle] = [applyMat4(now(pulley), pin), applyMat4(now(carrier), pin)];
            expect(Math.hypot(hub[0] - axle[0], hub[1] - axle[1], hub[2] - axle[2])).toBeLessThan(PIN_MM);
            // The front of a pulley that turns left goes along +x.
            const slip = leftOver(turned(now(pulley), "z") - (out / PULLEY.radius) * (180 / Math.PI));
            expect(Math.abs((slip * Math.PI) / 180) * PULLEY.radius).toBeLessThan(PIN_MM);
          }
        }
      }
    }
  });

  it("really reaches its belts: the arms as drawn touch them", () => {
    const y = (id: string) => {
      const mesh = partBodyMeshes(door).find((body) => body.id === id)?.mesh;
      return [mesh?.bounds.min[1], mesh?.bounds.max[1]];
    };
    for (const [side] of SIDES) {
      // A belt 8 thick on a pulley of 100: its outside is 108 from the middle of its leaf.
      expect(y(`lead_${side}`)[1]).toBeCloseTo(-108, 3);
      expect(y(`middle_${side}`)[0]).toBeCloseTo(-108, 3);
      expect(y(`middle_${side}`)[1]).toBeCloseTo(300 - 108, 3);
      expect(y(`outer_${side}`)[0]).toBeCloseTo(108, 3);
      expect(y(`outer_${side}`)[1]).toBeCloseTo(300 + 108, 3);
    }
  });

  it("passes nothing through anything else, shut, on its way and open", () => {
    for (const open of [0, 700, 2100, TRAVEL / 2, 4200, 5600, TRAVEL]) expect({ open, hits: hits(partBodyMeshes(door, { open })) }).toEqual({ open, hits: [] });
  }, 120_000);

  it("would say so if something did", () => {
    const bodies = partBodyMeshes(door);
    const pushed = bodies.map((body) => (body.id === "lead_left" ? { ...body, mesh: movedX(body.mesh, 60) } : body));
    expect(hits(pushed)).toContain("lead_left / lead_right");
  }, 60_000);

  it("leaves a clear way 12,602 mm wide and 6 m high", () => {
    // By hand, one half: open, the lead leaf's middle has gone from 1260 to 1260 + 6300 = 7560. Its leading edge, rubber
    // and all, is 1259 ahead of that: 7560 - 1259 = 6301. Both halves: 2 x 6301 = 12,602. That is 41 ft 4 in.
    const edge = (open: number, side: "min" | "max") => partBodyMeshes(door, { open }).filter(({ id }) => id !== "ground").map(({ mesh }) => mesh.bounds[side][0]);
    const right = edge(TRAVEL, "min").filter((x) => x > 0), left = edge(TRAVEL, "max").filter((x) => x < 0);
    const wide = Math.min(...right) - Math.max(...left);
    expect(wide).toBeCloseTo(12_602, 2);
    expect(HANGAR_DOOR.clearOpening).toEqual({ widthMm: 12_602, heightMm: 6000 });
    // Nothing fixed is in that way either, above the 50 mm rails.
    const ground = partBodyMeshes(door, { open: TRAVEL }).find(({ id }) => id === "ground");
    if (!ground) throw new Error("the door has no frame");
    expect(shared(ground.mesh, block([-6301, -2000, RAIL_TOP], [6301, 2000, 6000]))).toBeLessThan(1);
    // Shut, the two rubber edges are 2 mm apart, so nobody walks through.
    const lead = (side: string) => partBodyMeshes(door).find(({ id }) => id === `lead_${side}`)?.mesh.bounds;
    expect((lead("right")?.min[0] ?? NaN) - (lead("left")?.max[0] ?? NaN)).toBeCloseTo(2, 3);
  }, 60_000);

  it("stays inside the footprint it gives", () => {
    const { x, y, heightMm } = HANGAR_DOOR.footprint;
    for (const open of [0, TRAVEL / 2, TRAVEL]) for (const { mesh: { bounds: { min, max } } } of partBodyMeshes(door, { open })) {
      expect(min[0]).toBeGreaterThanOrEqual(x[0]);
      expect(max[0]).toBeLessThanOrEqual(x[1]);
      expect(min[1]).toBeGreaterThanOrEqual(y[0]);
      expect(max[1]).toBeLessThanOrEqual(y[1]);
      expect(min[2]).toBeGreaterThanOrEqual(0);
      expect(max[2]).toBeLessThanOrEqual(heightMm);
    }
  });
});

const solid = ({ positions, indices }: TriangleMesh): SolidOp => ({ kind: "mesh", positions, indices });
/** What two solids share, cubic millimetres. */
function shared(a: TriangleMesh, b: TriangleMesh): number {
  const { positions: p, indices } = engine.evaluate({ circularSegments: 32, steps: [{ id: "a", op: solid(a), operation: "join" }, { id: "b", op: solid(b), operation: "intersect" }] });
  let six = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a0, b0, c0] = [0, 1, 2].map((k) => 3 * (indices[i + k] ?? 0)) as [number, number, number];
    const at = (o: number, k: number) => p[o + k] ?? 0;
    six += at(a0, 0) * (at(b0, 1) * at(c0, 2) - at(b0, 2) * at(c0, 1)) - at(a0, 1) * (at(b0, 0) * at(c0, 2) - at(b0, 2) * at(c0, 0)) + at(a0, 2) * (at(b0, 0) * at(c0, 1) - at(b0, 1) * at(c0, 0));
  }
  return Math.abs(six / 6);
}
/** Every pair of bodies that share more than a film where they touch: 200 cubic millimetres, a cube 6 on a side. */
function hits(bodies: readonly { readonly id: string; readonly mesh: TriangleMesh }[]): string[] {
  const near = (a: TriangleMesh["bounds"], b: TriangleMesh["bounds"]) => ([0, 1, 2] as const).every((k) => a.min[k] < b.max[k] && b.min[k] < a.max[k]);
  return bodies.flatMap((a, i) => bodies.slice(i + 1).filter((b) => near(a.mesh.bounds, b.mesh.bounds) && shared(a.mesh, b.mesh) > 200).map((b) => `${a.id} / ${b.id}`));
}
function movedX(mesh: TriangleMesh, dx: number): TriangleMesh {
  const { min, max } = mesh.bounds;
  return { ...mesh, positions: mesh.positions.map((v, i) => (i % 3 === 0 ? v + dx : v)), bounds: { min: [min[0] + dx, min[1], min[2]], max: [max[0] + dx, max[1], max[2]] } };
}
function block(min: readonly [number, number, number], max: readonly [number, number, number]): TriangleMesh {
  return engine.evaluate({ circularSegments: 32, steps: [{ id: "block", operation: "join", op: {
    kind: "extrude", frame: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, 1] },
    loops: [[[min[0], min[1]], [max[0], min[1]], [max[0], max[1]], [min[0], max[1]]]], start: min[2], end: max[2],
  } }] });
}

// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The gantry crane people can work in a walk. Every place checked here is
 * worked out from the sizes below with a sine, a cosine or a sum, never by
 * asking the part for its own formulas.
 *
 * By hand:
 * - The load is 2.0 x 1.25 x 1.4 m = 3.5 m3 of concrete at 2,400 kg/m3, so 8,400 kg.
 * - Its hook covers 8.6 m along the girders, 8.0 m along the rails and 3.6 m up: 8.6 x 8.0 x 3.6 = 247.68 m3.
 * - Two falls of rope go up for each drum rope, so a full lift winds in 2 x 3,600 = 7,200 mm.
 *   Round a 520 mm circle that is 7,200 / (3.14159 x 520) = 4.407 turns.
 */
import { applyMat4, MeshCache, type Mat4Tuple, type Vec3Tuple } from "@permitzip/bim-geometry";
import {
  DRIVE_START, stepDrive, driveControlLimits, driveControls, driveOf, movedByHand, partBodyMeshes, partBodyPoses, PartPlay, partTypeDefinitionSchema, partTypeIssues, setPartMeshProvider, stepDriveControl, type PartBodyMesh,
} from "@permitzip/bim-kernel";
import type { Manifold, ManifoldToplevel } from "manifold-3d";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GANTRY_CRANE, gantryCraneType } from "../src/seed/big-mover-gantry-crane";

type Pose = { readonly travel: number; readonly trolley: number; readonly raise: number };
const TRAVEL = [-4000, 4000] as const, TROLLEY = [-4300, 4300] as const, RAISE = [0, 3600] as const;
const PIN_MM = 0.01;

const crane = gantryCraneType();
const middle = ([low, high]: readonly [number, number]) => (low + high) / 2;
const grid = (steps: number): Pose[] => {
  const along = ([low, high]: readonly [number, number]) => Array.from({ length: steps }, (_, i) => low + ((high - low) * i) / (steps - 1));
  return along(TRAVEL).flatMap((travel) => along(TROLLEY).flatMap((trolley) => along(RAISE).map((raise) => ({ travel, trolley, raise }))));
};
const named = ({ travel, trolley, raise }: Pose) => `travel ${travel}, trolley ${trolley}, raise ${raise}`;

/** Where a point drawn on a body is now. */
function places(pose: Pose): (body: string, at: Vec3Tuple) => Vec3Tuple {
  const moves = new Map<string, Mat4Tuple>(partBodyPoses(crane, pose).map(({ id, transform }) => [id, transform]));
  return (body, at) => {
    const move = moves.get(body);
    if (!move) throw new Error(`no body ${body}`);
    return applyMat4(move, at);
  };
}
/** The furthest any point is from where it should be, over every pose. */
function worst(steps: number, pairs: (pose: Pose, at: ReturnType<typeof places>) => readonly (readonly [Vec3Tuple, Vec3Tuple])[]): number {
  let most = 0;
  for (const pose of grid(steps)) for (const [is, should] of pairs(pose, places(pose))) most = Math.max(most, Math.hypot(is[0] - should[0], is[1] - should[1], is[2] - should[2]));
  return most;
}
/** A point `r` from an axis along x at (y, z), after rolling `mm` over: at the top it goes the way `way` says. */
const rolledAboutX = (x: number, y: number, z: number, r: number, mm: number, way: 1 | -1): Vec3Tuple => [x, y + way * r * Math.sin(mm / r), z + r * Math.cos(mm / r)];

let wasm: ManifoldToplevel;
beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  const loaded = require("manifold-3d") as { default?: () => Promise<ManifoldToplevel> } | (() => Promise<ManifoldToplevel>);
  const make = typeof loaded === "function" ? loaded : loaded.default;
  if (!make) throw new Error("manifold-3d has no initializer");
  wasm = await make();
  wasm.setup();
}, 60_000);
afterAll(() => setPartMeshProvider(null));

it("is a part type with nothing wrong, and says its own sizes", () => {
  expect(partTypeIssues(crane)).toEqual([]);
  // A saved model reads it back through this, which also has the most sketches and solids a part may have.
  expect(partTypeDefinitionSchema.safeParse(crane).error?.issues ?? []).toEqual([]);
  const all = partBodyMeshes(crane, { travel: 0, trolley: 0, raise: 0 }).map(({ mesh }) => mesh.bounds);
  const { x, y, topMm } = GANTRY_CRANE.footprint;
  const side = (axis: 0 | 1 | 2, end: "min" | "max") => Math[end](...all.map((b) => b[end][axis]));
  expect(side(0, "min")).toBeCloseTo(x[0], 1);
  expect(side(0, "max")).toBeCloseTo(x[1], 1);
  expect(side(1, "min")).toBeCloseTo(y[0], 1);
  expect(side(1, "max")).toBeCloseTo(y[1], 1);
  expect(side(2, "min")).toBeGreaterThanOrEqual(0);
  expect(side(2, "max")).toBeLessThanOrEqual(topMm);
});

it("stays inside its footprint wherever it goes", () => {
  const { x, y, topMm } = GANTRY_CRANE.footprint;
  for (const pose of grid(2)) for (const { mesh: { bounds: { min, max } } } of partBodyMeshes(crane, pose)) {
    expect(min[0]).toBeGreaterThanOrEqual(x[0] - 0.1);
    expect(max[0]).toBeLessThanOrEqual(x[1] + 0.1);
    expect(min[1]).toBeGreaterThanOrEqual(y[0] - 0.1);
    expect(max[1]).toBeLessThanOrEqual(y[1] + 0.1);
    expect(max[2]).toBeLessThanOrEqual(topMm);
  }
});

it("keeps the bare installation fixed when the driver holds movement keys in open space", () => {
  const drive = driveOf(crane);
  if (!drive) throw new Error("missing gantry controls");
  const fits = jest.fn(() => true);
  for (const throttle of [-1, 1]) for (const steer of [-1, 1]) {
    expect(stepDrive(drive, DRIVE_START, { throttle, steer }, 0.1, fits)).toEqual(DRIVE_START);
  }
  expect(fits).not.toHaveBeenCalled();
});

it("works each control from one end to the other from the cab, and the hook goes just as far", () => {
  const drive = driveOf(crane);
  if (!drive) throw new Error("nobody can drive it");
  const controls = driveControls(drive);
  expect(controls.map(({ param, keys }) => [param, keys.join("")])).toEqual([["travel", "RF"], ["trolley", "TG"], ["raise", "UJ"]]);
  for (const [i, ends] of [TRAVEL, TROLLEY, RAISE].entries()) {
    const control = controls[i];
    const limits = control && driveControlLimits(crane, control);
    if (!control || !limits) throw new Error("a control has no limits");
    expect([limits.min, limits.max]).toEqual([...ends]);
    for (const [way, end] of [[-1, ends[0]], [1, ends[1]]] as const) {
      let at = middle(ends);
      for (let frame = 0; frame < 2000; frame++) at = stepDriveControl(control, at, way, 1 / 60, limits);
      expect(at).toBe(end);
      const pose: Pose = { travel: 0, trolley: 0, raise: 0, [control.param]: end };
      const hook = places(pose)("block", [0, 0, 2470]);
      expect(hook[0]).toBeCloseTo(pose.trolley, 6);
      expect(hook[1]).toBeCloseTo(pose.travel, 6);
      expect(hook[2]).toBeCloseTo(2470 + pose.raise, 6);
    }
  }
});

it("works from the three levers on the ground too, each through every place it names", () => {
  const play = new PartPlay((id) => (id === "crane" ? { definition: crane, values: {} } : null), () => ["crane"]);
  const levers = crane.interactions?.filter(({ trigger }) => trigger === "use") ?? [];
  for (const { id, states } of levers) {
    expect(states?.length).toBe(3);
    for (const { name, values } of states ?? []) {
      expect(play.send("crane", id, name, true)).toBeNull();
      for (let frame = 0; frame < 60 * 12; frame++) play.step(1 / 60);
      for (const [param, value] of Object.entries(values)) expect(play.valuesOf("crane")[param] ?? middle(RAISE)).toBeCloseTo(Number(value), 6);
    }
  }
  expect(levers.map(({ id }) => id)).toEqual(["travel", "trolley", "hoist"]);
});

it("stops for whoever pulled a ground lever, and moves only what that lever is for", () => {
  for (const [use, param] of [["travel", "travel"], ["trolley", "trolley"], ["hoist", "raise"]] as const) {
    const start = { travel: 0, trolley: 0, raise: 1800 };
    const play = new PartPlay((id) => (id === "crane" ? { definition: crane, values: start } : null), () => ["crane"]);
    play.use("crane", use);
    // A walk doesn't stop what a person's own hand moves. It says so by the use that is moving the crane.
    const held: boolean[] = [];
    for (let i = 0; i < 200; i++) play.step(0.1, undefined, (_, by) => {
      held.push(by.trigger === "use" && movedByHand(crane, play.valuesOf("crane"), by));
      return i < 30 ? 1 : 0;
    });
    expect([use, held.length, held.includes(true)]).toEqual([use, 200, false]);
    const now = play.valuesOf("crane");
    for (const other of ["travel", "trolley", "raise"] as const) expect([use, other, now[other] !== start[other]]).toEqual([use, other, other === param]);
  }
});

it("has its end ties flat against both girders", () => {
  const bounds = new Map(partBodyMeshes(crane, { travel: 0, trolley: 0, raise: 0 }).map(({ id, mesh }) => [id, mesh.bounds]));
  // Girders are 380 wide about 900 either side, so their inside faces are 710 out.
  for (const name of ["west", "east"]) expect([bounds.get(`tie_${name}`)?.min[1], bounds.get(`tie_${name}`)?.max[1]]).toEqual([-710, 710]);
});

it("keeps its eight wheels on the floor rails, rolling and never sliding", () => {
  // Rail tops are 120 up. A wheel is 250 in radius, so its axle is 370 up.
  expect(worst(5, ({ travel }, at) => [-6000, 6000].flatMap((x) => [[-1, "a"], [-1, "b"], [1, "a"], [1, "b"]].flatMap(([end, which]) => {
    const y = Number(end) * 2400 + (which === "a" ? -330 : 330);
    const wheel = `wheel_${x < 0 ? "west" : "east"}_${Number(end) < 0 ? "south" : "north"}_${which}`;
    return [
      [at(wheel, [x, y, 370]), [x, y + travel, 120 + 250]],
      [at(wheel, [x, y, 620]), rolledAboutX(x, y + travel, 370, 250, travel, 1)],
    ] as const;
  })))).toBeLessThan(PIN_MM);
});

it("keeps the trolley's wheels on the girder rails, rolling and never sliding", () => {
  // Rail tops are 6,980 up. A wheel is 160 in radius.
  expect(worst(5, ({ travel, trolley }, at) => [-700, 700].flatMap((x) => [-900, 900].flatMap((y) => {
    const wheel = `trolley_wheel_${x < 0 ? "west" : "east"}_${y < 0 ? "south" : "north"}`;
    const turn = trolley / 160;
    return [
      [at(wheel, [x, y, 7140]), [x + trolley, y + travel, 6980 + 160]],
      [at(wheel, [x, y, 7300]), [x + trolley + 160 * Math.sin(turn), y + travel, 7140 + 160 * Math.cos(turn)]],
    ] as const;
  })))).toBeLessThan(PIN_MM);
});

describe("ropes", () => {
  const PIECES = [1, 2, 3, 4, 5] as const;
  /** Each piece is 950 long and laps the one above by 50 with the load down. */
  const drawnTop = (n: number) => 7650 - (n - 1) * 900;

  it("are drawn as five pieces on each fall, one inside the next", () => {
    const drawn = new Map(partBodyMeshes(crane, { travel: 0, trolley: 0, raise: 0 }).map(({ id, mesh }) => [id, mesh.bounds]));
    for (const n of PIECES.slice(1)) {
      const b = drawn.get(`rope_${n}`);
      if (!b) throw new Error(`no rope_${n}`);
      expect(b.max[2]).toBeCloseTo(drawnTop(n), 2);
      expect(b.min[2]).toBeCloseTo(drawnTop(n) - 950, 2);
      // Falls at 170 either side and 200 either way, and no fatter than 28.
      expect((b.max[0] + b.min[0]) / 2).toBeCloseTo(0, 0);
      expect(b.max[0]).toBeLessThanOrEqual(170 + 14);
      expect(b.max[1]).toBeLessThanOrEqual(200 + 14);
    }
  });

  it("go from the drum to the hook block with no gap, however high the hook is", () => {
    for (const pose of grid(5)) {
      const at = places(pose);
      for (const x of [-170, 170]) for (const y of [-200, 200]) {
        const top = (n: number) => at(n === 1 ? "trolley" : `rope_${n}`, [x, y, drawnTop(n)]);
        const foot = (n: number) => at(n === 1 ? "trolley" : `rope_${n}`, [x, y, drawnTop(n) - 950]);
        // The top is level with the drum's middle. The foot is level with the block's sheaves, which the load hangs from.
        expect(top(1)[2]).toBeCloseTo(7650, 2);
        expect(Math.abs(foot(5)[2] - at("block_sheaves", [x, 0, 3100])[2])).toBeLessThan(PIN_MM);
        for (const n of [2, 3, 4, 5]) {
          expect(Math.hypot(top(n)[0] - x - pose.trolley, top(n)[1] - y - pose.travel)).toBeLessThan(PIN_MM);
          const lap = top(n)[2] - foot(n - 1)[2];
          expect(lap).toBeGreaterThan(50 - PIN_MM);
          expect(lap).toBeLessThan(950 + PIN_MM);
        }
        // How much rope is out: 4,550 down to the lowest, and shorter by as much as the hook is up.
        expect(Math.abs(top(1)[2] - foot(5)[2] - (4550 - pose.raise))).toBeLessThan(PIN_MM);
      }
    }
  });

  it("wind on the drum as fast as the hook rises, 4.407 turns for a full lift", () => {
    // The drum's middle is 260 beyond the falls it takes in, so a point on its near side goes up as rope comes in.
    expect(worst(5, ({ travel, trolley, raise }, at) => {
      const turned = (2 * raise) / 260;
      return [[at("drum", [0, 200, 7650]), [trolley, 460 + travel - 260 * Math.cos(turned), 7650 + 260 * Math.sin(turned)]]];
    })).toBeLessThan(PIN_MM);
    expect((2 * (RAISE[1] - RAISE[0])) / (Math.PI * 520)).toBeCloseTo(4.407, 3);
    expect(GANTRY_CRANE.drumTurns).toBeCloseTo(4.407, 3);
  });

  it("turn the block's sheaves by the rope that runs round them", () => {
    expect(worst(5, ({ travel, trolley, raise }, at) => {
      const turned = raise / 200;
      return [[at("block_sheaves", [170, 200, 3100]), [170 + trolley, travel + 200 * Math.cos(turned), 3100 + raise + 200 * Math.sin(turned)]]];
    })).toBeLessThan(PIN_MM);
  });
});

it("carries the load on the hook and the driver with the crane", () => {
  expect(worst(5, ({ travel, trolley, raise }, at) => [
    [at("load", [0, 0, 20]), [trolley, travel, 20 + raise]],
    [at("cab", [-4000, -1700, 4150]), [-4000, -1700 + travel, 4150]],
  ])).toBeLessThan(PIN_MM);
  expect(driveOf(crane)).toMatchObject({ seatBody: "cab", seat: { x: -4000, y: -1700, z: 4150 } });
});

it("leans each ground lever the way the crane goes", () => {
  // Pivots are 1,090 up. The top of a lever is 260 above its pivot and leans up to 25 degrees.
  const lean = (share: number) => ((25 * Math.PI) / 180) * share;
  expect(worst(3, ({ travel, trolley, raise }, at) => {
    const [t, x, h] = [lean(travel / 4000), lean(trolley / 4300), lean((raise - 1800) / 1800)];
    return [
      [at("lever_travel", [-4220, -7200, 1350]), [-4220, -7200 + 260 * Math.sin(t), 1090 + 260 * Math.cos(t)]],
      [at("lever_trolley", [-4000, -7200, 1350]), [-4000 + 260 * Math.sin(x), -7200, 1090 + 260 * Math.cos(x)]],
      // Pulled back, toward whoever holds it, the load goes up.
      [at("lever_hoist", [-3780, -7200, 1350]), [-3780, -7200 - 260 * Math.sin(h), 1090 + 260 * Math.cos(h)]],
    ];
  })).toBeLessThan(PIN_MM);
});

it("passes through nothing at the ends and in the middle of every motion", () => {
  const ON: Readonly<Record<string, string>> = { block: "hook", load: "hook", rope_5: "hook", trolley: "trolley", rail_west: "floor", rail_east: "floor", post: "floor", ground: "floor" };
  const FRAME = ["frame_west", "frame_east", "girder_south", "girder_north", "walkway", "tie_west", "tie_east", "cab", "landing"];
  /** What is bolted together may share a joint. Everything else is its own. */
  const group = (id: string) => (FRAME.includes(id) ? "frame" : (ON[id] ?? id));
  const solid = ({ mesh }: PartBodyMesh): Manifold => {
    const m = new wasm.Mesh({ numProp: 3, vertProperties: mesh.positions, triVerts: mesh.indices });
    m.merge();
    return new wasm.Manifold(m);
  };
  /** A tenth of a cubic centimetre: what rounding leaves where two faces only touch. */
  const MOST_MM3 = 100;
  const met: string[] = [];
  let looked = 0;
  for (const pose of grid(3)) {
    const bodies = partBodyMeshes(crane, pose);
    const made = new Map<string, Manifold>();
    const of = (b: PartBodyMesh) => made.get(b.id) ?? made.set(b.id, solid(b)).get(b.id) ?? solid(b);
    bodies.forEach((a, i) => bodies.slice(i + 1).forEach((b) => {
      const [p, q] = [a.mesh.bounds, b.mesh.bounds];
      if (group(a.id) === group(b.id) || [0, 1, 2].some((k) => (p.min[k] ?? 0) >= (q.max[k] ?? 0) || (q.min[k] ?? 0) >= (p.max[k] ?? 0))) return;
      looked++;
      const both = of(a).intersect(of(b));
      if (both.volume() > MOST_MM3) met.push(`${a.id} and ${b.id}, ${Math.round(both.volume() / 1000)} cm3 at ${named(pose)}`);
      both.delete();
    }));
    for (const m of made.values()) m.delete();
  }
  expect(met).toEqual([]);
  expect(looked).toBeGreaterThan(500);
}, 120_000);

it("has the load's weight written on it, and says how much room its hook covers", () => {
  const block = partBodyMeshes(crane, { travel: 0, trolley: 0, raise: 0 }).find(({ id }) => id === "load")?.mesh.bounds;
  // The slings stay inside the block's plan, so its sides are the block's.
  expect(block && [block.max[0] - block.min[0], block.max[1] - block.min[1]].map(Math.round)).toEqual([2000, 1250]);
  expect(GANTRY_CRANE.loadKg).toBe(8400);
  expect(JSON.stringify(crane.materials)).toContain("8,400 kg");
  expect(GANTRY_CRANE.hookCoversM3).toBeCloseTo(247.68, 6);
});

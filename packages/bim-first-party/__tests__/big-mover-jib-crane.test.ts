/** @jest-environment node */
// The jib crane: its luff cylinder stays on both pins, its hook hangs plumb and holds its height, and nothing runs through anything else.
import { MeshCache } from "@permitzip/bim-geometry";
import { driveControls, driveFollowers, driveOf, partBodyMeshes, partBodyPoses, partTypeIssues, setPartMeshProvider, type PartModel3, type PartTypeDefinition, type Vec3 } from "@permitzip/bim-kernel";
import createManifold from "manifold-3d";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { BIG_MOVER_JIB_CRANE, jibCraneType } from "../src/seed/big-mover-jib-crane";

type Pose = Readonly<Record<"slew" | "luff" | "hook", number>>;
const crane = jibCraneType();
const must = <T>(value: T | undefined | null, what: string): T => {
  if (value === undefined || value === null) throw new Error(`no ${what}`);
  return value;
};
const { controls } = BIG_MOVER_JIB_CRANE;
const range = (name: keyof Pose): readonly number[] => [controls[name].min, (controls[name].min + controls[name].max) / 2, controls[name].max];
/** Both ends and the middle of every control, with every other. */
const poses: readonly Pose[] = range("slew").flatMap((slew) => range("luff").flatMap((luff) => range("hook").map((hook) => ({ slew, luff, hook }))));
/** A fine walk up the luff, somewhere off square to the axes. */
const climb: readonly Pose[] = Array.from({ length: 66 }, (_, i) => ({ slew: 37, luff: 10 + i, hook: 2500 }));

// The machine again in this test's own numbers: ahead of the slew centre and up from the floor, millimetres.
const HEEL = [900, 5600], CYLINDER_FOOT = [1600, 4500], JIB = 10_000, LUG = [4000, -800], SHEAVE = 280, NEAREST = 2700;
const deg = Math.PI / 180;
/** Ahead and up, to the world with the house slewed. */
const slewed = ([ahead, up]: readonly number[], slew: number, x = 0): Vec3 => {
  const [a, c, s] = [ahead ?? NaN, Math.cos(slew * deg), Math.sin(slew * deg)];
  return [x * c - a * s, x * s + a * c, up ?? NaN];
};
/** A point of the jib: along it, and square to it. */
const onJib = (along: number, off: number, luff: number) => [must(HEEL[0], "heel") + along * Math.cos(luff * deg) - off * Math.sin(luff * deg), must(HEEL[1], "heel") + along * Math.sin(luff * deg) + off * Math.cos(luff * deg)];
/** How high the hook is: where it was asked to be, but never nearer the jib head than its stop. */
const hookUp = ({ luff, hook }: Pose) => Math.min(hook, must(onJib(JIB, 0, luff)[1], "head") - NEAREST);

const placed = (values: Pose, type = crane) => {
  const bodies = new Map(partBodyPoses(type, values).map(({ id, transform }) => [id, transform]));
  return (body: string, [x, y, z]: Vec3): Vec3 => {
    // Column by column: where the axes go, then the shift.
    const m = must(bodies.get(body), body), on = (row: 0 | 1 | 2) => (m[row] ?? NaN) * x + (m[4 + row] ?? NaN) * y + (m[8 + row] ?? NaN) * z + (m[12 + row] ?? NaN);
    return [on(0), on(1), on(2)];
  };
};
const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const modelOf = ({ model }: PartTypeDefinition): PartModel3 => {
  if (!model || !("schema" in model) || model.schema !== 3) throw new Error("the crane has bodies and joints");
  return model;
};
const PIN_MM = 0.01;

it("is a part with nothing wrong, and its record says what it is", () => {
  expect(partTypeIssues(crane)).toEqual([]);
  const drive = must(driveOf(crane), "drive");
  expect(driveControls(drive).map(({ param, keys }) => [param, ...keys])).toEqual([["luff", "R", "F"], ["slew", "T", "G"], ["hook", "U", "J"]]);
  expect(driveFollowers(crane, drive)).not.toBeNull();
  for (const [name, { min, max, start }] of Object.entries(controls)) expect(crane.instanceParams.find((p) => p.name === name)).toMatchObject({ min, max, default: start });
});

it("puts the jib, the house and the hook at both ends of every control", () => {
  const start: Pose = { slew: controls.slew.start, luff: controls.luff.start, hook: controls.hook.start };
  const head: Vec3 = [0, 10_900, 5600];
  for (const luff of range("luff")) expect(apart(placed({ ...start, luff })("jib_head", head), slewed(onJib(JIB, 0, luff), start.slew))).toBeLessThan(PIN_MM);
  for (const slew of range("slew")) expect(apart(placed({ ...start, slew })("jib_head", head), slewed(onJib(JIB, 0, start.luff), slew))).toBeLessThan(PIN_MM);
  // Drawn with the jib level, the hook's seat is 2,700 under the head's pin. As placed, the hook gets to both its ends.
  for (const hook of range("hook")) expect(placed({ ...start, hook })("hook", [0, 11_180, 2900])[2]).toBeCloseTo(hook, 3);
});

it("keeps the luff cylinder on both its pins all the way", () => {
  for (const values of [...poses, ...climb]) {
    const at = placed(values), foot = slewed(CYLINDER_FOOT, values.slew), lug = slewed(onJib(must(LUG[0], "lug"), must(LUG[1], "lug"), values.luff), values.slew);
    // Drawn level from its foot, with its rod out to 4,200.
    expect(apart(at("luff_barrel", [0, 1600, 4500]), foot)).toBeLessThan(PIN_MM);
    expect(apart(at("luff_rod", [0, 5800, 4500]), lug)).toBeLessThan(PIN_MM);
    expect(apart(at("jib_mid", [0, 4900, 4800]), lug)).toBeLessThan(PIN_MM);
    // The rod runs along the barrel's middle: its piston is on the line between the pins, between the cap and the gland.
    const length = apart(foot, lug), piston = at("luff_rod", [0, 2580, 4500]), along = apart(foot, piston);
    expect(along + apart(piston, lug) - length).toBeLessThan(1e-6);
    expect(along).toBeGreaterThan(240);
    expect(along).toBeLessThan(2900);
    // The cosine rule, from the two pins' distances to the heel: 1,303.84 and 4,079.22, and the angle between them, 46.21 more than the luff.
    const byCosines = Math.sqrt(1_700_000 + 16_640_000 - 2 * Math.sqrt(1_700_000 * 16_640_000) * Math.cos((values.luff + Math.atan(1100 / 700) / deg - Math.atan(0.2) / deg) * deg));
    expect(Math.abs(length - byCosines)).toBeLessThan(PIN_MM);
  }
});

it("hangs its hook plumb under the head, on rope with no gaps", () => {
  const ropes = modelOf(crane).bodies.filter(({ id }) => id.startsWith("rope_")).map(({ id }) => id);
  expect(ropes).toHaveLength(8);
  for (const values of [...poses, ...climb]) {
    const at = placed(values), head = onJib(JIB, 0, values.luff), ahead = must(head[0], "head") + SHEAVE, up = must(head[1], "head");
    // The rope leaves the front of the sheave, 280 ahead of its pin, so the hook is there too at every luff.
    expect(apart(at("hook", [0, 11_180, 2900]), slewed([ahead, hookUp(values)], values.slew))).toBeLessThan(PIN_MM);
    // Upright: a point 1,000 over another as drawn is 1,000 straight over it.
    const [low, high] = [at("hook", [0, 11_180, 2900]), at("hook", [0, 11_180, 3900])];
    expect(Math.hypot(high[0] - low[0], high[1] - low[1])).toBeLessThan(PIN_MM);
    // Both falls: from level with the head's pin down to level with the block's, each length starting before the last one ends.
    for (const x of [-110, 110]) {
      const lengths = ropes.map((id) => ({ top: at(id, [x, 11_180, 5600]), foot: at(id, [x, 11_180, 3650]) }));
      for (const { top } of lengths) expect(apart([top[0], top[1], 0], slewed([ahead, 0], values.slew, x))).toBeLessThan(PIN_MM);
      expect(must(lengths[0], "rope").top[2]).toBeCloseTo(up, 3);
      for (let i = 1; i < lengths.length; i++) expect(must(lengths[i], "rope").top[2]).toBeGreaterThanOrEqual(must(lengths[i - 1], "rope").foot[2]);
      expect(must(lengths.at(-1), "rope").foot[2]).toBeCloseTo(hookUp(values) + 700, 3);
    }
  }
});

it("holds the hook level while the jib luffs, and gives the numbers worked out by hand", () => {
  // Jib 10,000 at 60 degrees from a heel 900 ahead: the head is 900 + 10,000 x 0.5 = 5,900 ahead, and the rope 280 past it: 6,180.
  expect(BIG_MOVER_JIB_CRANE.reachMm(60)).toBeCloseTo(6180, 6);
  expect(placed({ slew: 0, luff: 60, hook: 2500 })("hook", [0, 11_180, 2900])[1]).toBeCloseTo(6180, 3);
  for (const values of climb) expect(placed(values)("hook", [0, 11_180, 2900])[2]).toBeCloseTo(2500, 3);
  // Jib right down at 10 degrees: the head is 5,600 + 10,000 x 0.173648 = 7,336.48 up, so the hook stops 2,700 under it.
  expect(placed({ slew: 0, luff: 10, hook: 10_000 })("hook", [0, 11_180, 2900])[2]).toBeCloseTo(4636.482, 2);
  // The clear circle holds everything that turns, and the whole machine stands under its height.
  const reach = Math.max(...poses.flatMap((values) => partBodyMeshes(crane, values)).map(({ mesh: { positions } }) => {
    let far = 0;
    for (let i = 0; i < positions.length; i += 3) far = Math.max(far, Math.hypot(positions[i] ?? 0, positions[i + 1] ?? 0));
    return far;
  }));
  expect(reach).toBeLessThanOrEqual(BIG_MOVER_JIB_CRANE.footprint.clearRadiusMm);
  expect(reach).toBeGreaterThan(BIG_MOVER_JIB_CRANE.footprint.clearRadiusMm - 250);
  expect(Math.max(...poses.flatMap((values) => partBodyMeshes(crane, values)).map(({ mesh }) => mesh.bounds.max[2]))).toBeLessThanOrEqual(BIG_MOVER_JIB_CRANE.footprint.heightMm);
}, 120_000);

it("has room to stand on its platform, whichever way its house is turned", () => {
  // The platform is 2,120 up and 1,380 in radius, and the deck that turns over it is 4,300 up: 2,180 to stand in.
  // Only the slew ring and the turntable on it are lower, within 980 of the middle and in against the column.
  const low = poses.flatMap((values) => partBodyMeshes(crane, values)).filter(({ id }) => id !== "ground" && !/^(wheel|fork)_/.test(id)).flatMap(({ id, mesh: { positions } }) =>
    Array.from({ length: positions.length / 3 }, (_, i) => ({ id, out: Math.hypot(positions[3 * i] ?? 0, positions[3 * i + 1] ?? 0), up: positions[3 * i + 2] ?? 0 })).filter(({ out, up }) => up < 2120 + 2180 - 0.01 && out < 1380 && out > 981));
  expect(low).toEqual([]);
  const base = must(partBodyMeshes(crane, {}).find(({ id }) => id === "ground"), "base").mesh.positions;
  const heights = Array.from({ length: base.length / 3 }, (_, i) => [Math.hypot(base[3 * i] ?? 0, base[3 * i + 1] ?? 0), base[3 * i + 2] ?? 0] as const);
  expect(heights.some(([out, up]) => Math.abs(out - 1380) < 0.01 && Math.abs(up - 2120) < 0.01)).toBe(true);
}, 120_000);

it("says so when the rod comes off its pin", () => {
  const model = modelOf(crane);
  const off: PartModel3 = { ...model, closures: model.closures.map((c) => (c.kind === "coincident" ? { ...c, b: { ...c.b, at: { ...c.b.at, y: Number(c.b.at.y) + 1 } } } : c)) };
  expect(() => partBodyPoses({ ...crane, model: off }, { luff: 40 })).toThrow();
});

describe("its solids", () => {
  let wasm: Awaited<ReturnType<typeof createManifold>>;
  beforeAll(async () => {
    wasm = await createManifold();
    wasm.setup();
  });
  /** How much of each pair of bodies is in the same place, cubic millimetres. Lengths of the one rope lie over each other: that is how it pays out. */
  function shared(values: Record<string, number>, shift: Vec3 = [0, 0, 0]): string[] {
    const solids = partBodyMeshes(crane, values).map(({ id, mesh: { positions, indices, bounds } }) => {
      const mesh = new wasm.Mesh({ numProp: 3, vertProperties: positions, triVerts: indices });
      mesh.merge();
      const made = new wasm.Manifold(mesh), solid = id === "jib_mid" ? made.translate([...shift]) : made;
      return { id, solid, bounds };
    });
    const found: string[] = [];
    solids.forEach((a, i) => solids.slice(i + 1).forEach((b) => {
      if (a.id.startsWith("rope_") && b.id.startsWith("rope_")) return;
      if (shift.every((v) => v === 0) && ([0, 1, 2] as const).some((k) => a.bounds.max[k] < b.bounds.min[k] || b.bounds.max[k] < a.bounds.min[k])) return;
      const both = a.solid.intersect(b.solid), volume = both.volume();
      both.delete();
      if (volume > 1) found.push(`${a.id} and ${b.id}: ${Math.round(volume)}`);
    }));
    for (const { solid } of solids) solid.delete();
    return found;
  }

  it.each(range("slew"))("run through nothing else, slewed %d, at both ends and the middle of the luff and the hook", (slew) => {
    for (const values of poses.filter((p) => p.slew === slew)) expect({ values, shared: shared(values) }).toEqual({ values, shared: [] });
  }, 240_000);

  it("run through nothing else with its wheels steered and rolled", () => {
    for (const steer of [-25, 25]) expect(shared({ slew: 90, luff: 10, hook: 500, steer, rolled: 700 })).toEqual([]);
  }, 120_000);

  it("would be caught if they did", () => {
    expect(shared({ luff: 40 }, [0, 0, -200]).join()).toContain("jib_mid and luff_rod");
  }, 120_000);
});

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())), 60_000);
afterAll(() => setPartMeshProvider(null));

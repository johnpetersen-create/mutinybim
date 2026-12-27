/** @jest-environment node */
// A truck with forks and boxes to lift, drawn so every stop is arithmetic. The truck faces +y, and its forks reach 1,000 to 2,000 ahead at 50 to 90 high.
import { applyMat4, partDefinition, type BimElement, type DrivePose, type LoadPlace, type ModelState } from "@permitzip/bim-kernel";
import { checkStraightMove, openDrive, type ForkScene } from "../src";

type Triple = readonly [number, number, number];
const rec = (id: string, kind: string, data: object) => ({ id, kind, version: 1, authoredRev: {}, partition: { level: "floor" }, ...data }) as unknown as BimElement;
const box = (center: Triple, size: Triple) => ({ kind: "box", center, size });
const base = { category: "generic" as const, typeParams: [], typeValues: {}, connectors: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin" as const, libraryVersion: "1" } };
const solid = (id: string, geometry: readonly object[], behaviors: readonly object[] = []) => rec(id, "part_type", { definition: partDefinition("Test", { ...base, typeName: id, instanceParams: [], geometry: geometry as never, ...(behaviors.length ? { behaviors: behaviors as never } : {}) }) });
/** A box of a mechanism, by its spans. */
const drawn = (id: string, [x0, x1]: readonly [number, number], [y0, y1]: readonly [number, number], [z0, z1]: readonly [number, number]) => {
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const;
  return {
    sketch: { id, name: id, plane: "base", points: corners.map(([u, v], i) => ({ id: `${id}_${i}`, u, v })), entities: [{ kind: "rectangle", id: `${id}_e`, corners: corners.map((_, i) => `${id}_${i}`) }], constraints: corners.map(([u, v], i) => ({ kind: "fix", point: `${id}_${i}`, u, v })) },
    profile: { id: `${id}_p`, name: id, sketch: id, outer: { edges: [`${id}_e`] } },
    feature: { kind: "extrude", id: `${id}_s`, name: id, operation: "join", profile: `${id}_p`, start: z0, end: z1 },
  };
};
const TRUCK = [drawn("body", [-500, 500], [-1000, 900], [100, 2000]), drawn("left", [-300, -200], [1000, 2000], [50, 90]), drawn("right", [200, 300], [1000, 2000], [50, 90])];
const truckType = (capacityKg?: number, tiltFormula?: string, liftFormula?: string) => rec("truck-type", "part_type", { definition: partDefinition("Test", {
  ...base, typeName: "truck", geometry: [],
  instanceParams: [{ name: "lift", label: "Raised", kind: "length", unit: "mm", min: 0, max: 3000, default: 0 }, { name: "tilt", label: "Tilted back", kind: "angle", min: -4, max: 8, default: 0 }],
  behaviors: [{ kind: "drive", name: "Truck", seat: { x: 0, y: 0, z: 800 }, topSpeedMmPerSec: 4000, accelerationMmPerSec2: 4000, turnDegPerSec: 90, forks: { body: "forks", ...(capacityKg ? { capacityKg } : {}) } }],
  model: {
    schema: 3, id: "truck", referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [],
    sketches: TRUCK.map((t) => t.sketch), profiles: TRUCK.map((t) => t.profile), features: TRUCK.map((t) => t.feature),
    bodies: [{ id: "mast", name: "Mast", features: [] }, { id: "forks", name: "Forks", features: ["left_s", "right_s"] }],
    joints: [
      { kind: "revolute", id: "tilt", name: "Tilt", parent: "ground", child: "mast", axis: { at: { x: 0, y: 900, z: 0 }, along: "x" }, value: tiltFormula ? { formula: tiltFormula } : { param: "tilt" } },
      { kind: "prismatic", id: "lift", name: "Lift", parent: "mast", child: "forks", axis: { at: { x: 0, y: 900, z: 0 }, along: "z" }, value: liftFormula ? { formula: liftFormula } : { param: "lift" } },
    ],
  } as never,
}) });
interface Thing { readonly at: Triple; readonly boxes: readonly object[]; readonly load?: number | true; readonly deg?: number }
/** 1,200 wide, 1,000 deep: two runners 100 high under a box, 1,000 high in all. */
const CRATE = [box([-500, 0, 50], [100, 1000, 100]), box([500, 0, 50], [100, 1000, 100]), box([0, 0, 550], [1200, 1000, 900])];
const crate = (x: number, y: number, z = 0, load: number | true = true): Thing => ({ at: [x, y, z], boxes: CRATE, load });
const FLOOR: Thing = { at: [0, 0, 0], boxes: [box([0, 0, -50], [90_000, 90_000, 100])] };
function model(things: Record<string, Thing>, { deg = 0, capacityKg, at = [0, 0], tiltFormula, liftFormula }: { deg?: number; capacityKg?: number; at?: readonly [number, number]; tiltFormula?: string; liftFormula?: string } = {}): ModelState {
  const place = (id: string, typeId: string, [x, y, z]: Triple, rotationDeg: number) => rec(id, "part", { typeId, position: { x, y }, offsetMm: z, levelId: "floor", rotationDeg, values: {}, mark: id });
  const elements = [rec("floor", "level", { name: "floor", elevationMm: 0 }), truckType(capacityKg, tiltFormula, liftFormula), place("truck", "truck-type", [at[0], at[1], 0], deg),
    ...Object.entries({ slab: FLOOR, ...things }).flatMap(([id, t]) => [solid(`${id}-type`, t.boxes, t.load ? [{ kind: "load", ...(t.load === true ? {} : { massKg: t.load }) }] : []), place(id, `${id}-type`, t.at, t.deg ?? 0)])];
  return { modelId: "loads", revision: 0, elements: Object.fromEntries(elements.map((e) => [e.id, e])), connections: [], settings: {} } as unknown as ModelState;
}
const pose = (xMm: number, yMm = 0, headingDeg = 0): DrivePose => ({ xMm, yMm, headingDeg });
/** One truck in one model, and what its forks have done to the loads. */
function driver(m: ModelState) {
  const drive = openDrive(m, "truck"), forks = drive?.forks;
  if (!drive || !forks) throw new Error("the truck should have forks");
  const nearIds = Object.keys(m.elements);
  const loads = new Map<string, LoadPlace>();
  const scene = (at: DrivePose, from: object, to: object): ForkScene => ({
    pose: at, upMm: 0, nearIds, loads,
    valuesAt: (share) => Object.fromEntries(Object.entries(from).map(([k, v]) => [k, Number(v) + (Number((to as Record<string, number>)[k]) - Number(v)) * share])),
  });
  return {
    loads,
    under: (at: DrivePose, from: object, to: object) => forks.under(scene(at, from, to)),
    shift: (at: DrivePose, from: object, to: object, id = "crate") => forks.shift(scene(at, from, to), id),
    vouches: (at: DrivePose, from: object, to: object, id = "crate") => forks.vouches(scene(at, from, to), id),
    step: (from: DrivePose, to: DrivePose, values: Record<string, number>) => drive.step(from, to, values, 0, nearIds, loads),
    /** Go in under the crate `at` this pose and lift it this far off the floor. */
    lift(at: DrivePose, upMm: number) {
      const met = forks.under(scene(at, { lift: 0 }, { lift: 100 }));
      if (!met?.place) throw new Error(`it should lift: ${met?.refused ?? "nothing there"}`);
      loads.set(met.loadId, met.place);
      const values = { lift: met.share * 100 + upMm };
      expect(forks.shift(scene(at, { lift: met.share * 100 }, values), met.loadId)).toMatchObject({ share: 1, obstacleId: null });
      return values;
    },
  };
}

describe("picking a load up", () => {
  // The crate's near face is 5,500 ahead. The forks' tips are 2,000 ahead of the truck, so they are all the way through at 4,500.
  it("takes it once the forks touch its underside, 10 above their tops, and not before", () => {
    const { under } = driver(model({ crate: crate(0, 6000) }));
    expect(under(pose(4500), { lift: 0 }, { lift: 9.9 })).toBeNull();
    const met = under(pose(4500), { lift: 0 }, { lift: 40 });
    expect(met).toMatchObject({ loadId: "crate", refused: null, place: { on: "truck" } });
    expect((met?.share ?? NaN) * 40).toBeCloseTo(10, 3);
  });

  it("wants the forks two thirds of the way in", () => {
    const { under } = driver(model({ crate: crate(0, 6000) }));
    // 666.7 of its 1,000.
    expect(under(pose(4500 - 334), { lift: 0 }, { lift: 40 })).toMatchObject({ refused: "short", place: null });
    expect(under(pose(4500 - 333), { lift: 0 }, { lift: 40 })).toMatchObject({ refused: null });
  });

  it("wants it square, level and in the middle", () => {
    const at = (thing: Partial<Thing>) => driver(model({ crate: { ...crate(0, 6000), ...thing } })).under(pose(4500), { lift: 0 }, { lift: 60 })?.refused;
    expect(at({ at: [149, 6000, 0] })).toBeNull();
    expect(at({ at: [151, 6000, 0] })).toBe("aside");
    expect(at({ deg: 4.9 })).toBeNull();
    expect(at({ deg: 5.1 })).toBe("askew");
    expect(at({ deg: 180 })).toBeNull();
    const { under } = driver(model({ crate: crate(0, 6000) }));
    expect(under(pose(4500), { lift: 0, tilt: -0.9 }, { lift: 40, tilt: -0.9 })?.refused).toBeNull();
    expect(under(pose(4500), { lift: 0, tilt: -1.1 }, { lift: 40, tilt: -1.1 })?.refused).toBe("tilted");
  });

  it("leaves what is heavier than the truck says it lifts", () => {
    const refused = (massKg: number | true, capacityKg?: number) => driver(model({ crate: crate(0, 6000, 0, massKg) }, capacityKg ? { capacityKg } : {})).under(pose(4500), { lift: 0 }, { lift: 40 })?.refused;
    expect([refused(2001, 2000), refused(2000, 2000), refused(true, 2000), refused(9999)]).toEqual(["heavy", null, null, null]);
  });

  it("leaves one it can't read exactly, and anything that isn't a load", () => {
    const drum = { at: [0, 6000, 100] as const, boxes: [{ kind: "cylinder", axis: "z", center: [0, 0, 450], radius: 500, height: 900 }], load: true as const };
    expect(driver(model({ crate: drum })).under(pose(4500), { lift: 0 }, { lift: 60 })).toMatchObject({ refused: "unread", place: null });
    expect(driver(model({ crate: { at: [0, 6000, 0], boxes: CRATE } })).under(pose(4500), { lift: 0 }, { lift: 60 })).toBeNull();
  });

  it("lifts the top one of a stack and leaves the bottom one, which says what stands on it", () => {
    const m = model({ crate: crate(0, 6000), upper: crate(0, 6000, 1000) });
    expect(driver(m).under(pose(4500), { lift: 0 }, { lift: 40 })).toMatchObject({ loadId: "crate", refused: "covered", coveredBy: "upper", place: null });
    expect(driver(m).under(pose(4500), { lift: 980 }, { lift: 1040 })).toMatchObject({ loadId: "upper", refused: null });
  });

  it("isn't done by forks that come down on it", () => {
    expect(driver(model({ crate: crate(0, 6000) })).under(pose(4500), { lift: 1200 }, { lift: 800 })).toBeNull();
  });
});

describe("who answers for forks and a load", () => {
  it("is this check while they go up from under it, and not from deep in it, downward or for one it can't read", () => {
    const d = driver(model({ crate: crate(0, 6000), drum: { at: [5000, 6000, 0], boxes: [{ kind: "cylinder", axis: "z", center: [0, 0, 500], radius: 500, height: 800 }], load: true } }));
    expect(d.vouches(pose(4500), { lift: 0 }, { lift: 12 })).toBe(true);
    expect(d.vouches(pose(4500), { lift: 12 }, { lift: 0 })).toBe(false);
    expect(d.vouches(pose(4500), { lift: 500 }, { lift: 512 })).toBe(false);
    expect(d.vouches(pose(4500, -5000), { lift: 0 }, { lift: 12 }, "drum")).toBe(false);
  });
});

describe("driving with a load on", () => {
  // Two posts 1,100 apart with their faces 9,950 ahead: the forks and the body pass, and the crate's 1,200 doesn't.
  const post = (x: number): Thing => ({ at: [x, 10_000, 0], boxes: [box([0, 0, 1500], [100, 100, 3000])] });
  const gap = { left: post(-600), right: post(600) };

  it("is stopped by the load, by its far face, where the empty truck goes on", () => {
    const start = pose(4500);
    const empty = driver(model({ ...gap, crate: crate(0, 6000) }));
    // Out of the crate's way, the same drive meets nothing.
    expect(driver(model(gap)).step(start, pose(12_000), { lift: 200 })).toBeNull();
    const values = empty.lift(start, 200);
    const met = empty.step(start, pose(12_000), values);
    expect(met).toMatchObject({ loadId: "crate" });
    expect(["left", "right"]).toContain(met?.obstacleId);
    // The crate reaches 6,500 when the truck is at 4,500, so 3,450 to go.
    expect((met?.share ?? NaN) * 7500).toBeCloseTo(3450, 2);
  });

  it("answers the same turned and far from the origin", () => {
    const [x, y, deg] = [60_000, 760_000, 37], t = deg * Math.PI / 180;
    const spun = ({ at: [u, v, z], ...thing }: Thing): Thing => ({ ...thing, deg, at: [x + u * Math.cos(t) - v * Math.sin(t), y + u * Math.sin(t) + v * Math.cos(t), z] });
    const d = driver(model({ slab: { ...FLOOR, at: [x, y, 0] }, left: spun(gap.left), right: spun(gap.right), crate: spun(crate(0, 6000)) }, { deg, at: [x, y] }));
    const values = d.lift(pose(4500), 200);
    expect((d.step(pose(4500), pose(12_000), values)?.share ?? NaN) * 7500).toBeCloseTo(3450, 2);
  });

  it("isn't stopped by its own old place, the floor it left or the stack it stood on", () => {
    for (const under of [0, 1000]) {
      const d = driver(model({ crate: crate(0, 6000, under), ...(under ? { lower: crate(0, 6000) } : {}) }));
      const from = { lift: under };
      const met = d.under(pose(4500), from, { lift: under + 40 });
      if (!met?.place) throw new Error("it should lift");
      d.loads.set("crate", met.place);
      // Still touching what it stood on.
      const values = { lift: under + 40 * met.share };
      expect(d.step(pose(4500), pose(4000), values)).toBeNull();
      // The truck's own body is 100 short of the crate below.
      expect(d.step(pose(4500), pose(4590), values)).toBeNull();
      expect(d.shift(pose(4500), values, { lift: under + 700 })).toMatchObject({ share: 1, obstacleId: null, down: false });
    }
  });

  it("moves with the lift and the tilt", () => {
    // A bar over the way: its underside is 2,000 up and its near face 9,950 ahead.
    const bar: Thing = { at: [0, 10_000, 0], boxes: [box([0, 0, 2100], [4000, 100, 200])] };
    const d = driver(model({ crate: crate(0, 6000), bar }));
    d.lift(pose(4500), 0);
    // Its top is 1,000 up as it stands, so it goes under until it is raised 1,000. The truck's own body is 2,000 high and only touches.
    expect(d.step(pose(4500), pose(7500), { lift: 1000 })).toBeNull();
    expect(d.step(pose(4500), pose(8500), { lift: 1020 })).toMatchObject({ obstacleId: "bar", loadId: "crate" });
    // Tilted back 8 degrees about a hinge 900 ahead, its near top edge rises less than its far one: 2,000 ahead of the truck, 1,100 from the hinge.
    const t = 8 * Math.PI / 180, top = (lift: number) => (1000 + lift - 10) * Math.cos(t) + 1100 * Math.sin(t);
    const least = (2000 - 1100 * Math.sin(t)) / Math.cos(t) - 990;
    expect(top(least)).toBeCloseTo(2000, 6);
    expect(d.step(pose(4500), pose(8500), { lift: least - 1, tilt: 8 })).toBeNull();
    expect(d.step(pose(4500), pose(8500), { lift: least + 1, tilt: 8 })).toMatchObject({ obstacleId: "bar", loadId: "crate" });
  });

  it("stops the lift where the load meets something above it", () => {
    const roof: Thing = { at: [0, 6000, 0], boxes: [box([0, 0, 1600], [4000, 4000, 200])] };
    const d = driver(model({ crate: crate(0, 6000), roof }));
    const from = d.lift(pose(4500), 0);
    const met = d.shift(pose(4500), from, { lift: from.lift + 1000 });
    // Its top is at 1,000 and the roof's underside at 1,500.
    expect(met).toMatchObject({ obstacleId: "roof", down: false });
    expect((met?.share ?? NaN) * 1000).toBeCloseTo(500, 2);
  });
});

describe("setting a load down", () => {
  it("comes to rest on the floor, stays there and is in the way from then on", () => {
    const d = driver(model({ crate: crate(0, 6000) }));
    const up = d.lift(pose(4500), 300);
    const rest = d.shift(pose(1500), up, { lift: 0 });
    expect(rest).toMatchObject({ obstacleId: "slab", down: true, standing: { on: null } });
    expect(up.lift * (1 - (rest?.share ?? NaN))).toBeCloseTo(10, 2);
    if (!rest?.standing) throw new Error("it should stand");
    // Carried 3,000 back from 6,000.
    const [x, y, z] = applyMat4(rest.standing.at, [0, 0, 0]);
    expect([x, y, z].map((n) => Math.round(n * 100) / 100 + 0)).toEqual([0, 3000, 0]);
    d.loads.set("crate", rest.standing);
    // Out backward, then ahead again with the forks high: the truck's body, 900 ahead, meets its face at 2,500.
    expect(d.step(pose(1500), pose(-2000), { lift: 10 })).toBeNull();
    const back = d.step(pose(-2000), pose(4500), { lift: 1500 });
    expect(back).toMatchObject({ obstacleId: "crate", piece: "body" });
    expect(back).not.toHaveProperty("loadId");
    expect((back?.share ?? NaN) * 6500).toBeCloseTo(3600, 2);
    // Its old place is empty.
    expect(driver(model({})).step(pose(3500), pose(6000), { lift: 0 })).toBeNull();
    expect(d.step(pose(3500), pose(6000), { lift: 1500 })).toBeNull();
  });

  it("stands on another load, and can be lifted off it again", () => {
    const d = driver(model({ crate: crate(0, 6000), other: crate(5000, 6000) }));
    const up = { lift: d.lift(pose(4500), 1200).lift };
    const beside = pose(4500, -5000);
    const rest = d.shift(beside, up, { lift: 0 });
    expect(rest).toMatchObject({ obstacleId: "other", down: true });
    if (!rest?.standing) throw new Error("it should stand");
    expect(applyMat4(rest.standing.at, [0, 0, 0])[2]).toBeCloseTo(1000, 2);
    d.loads.set("crate", rest.standing);
    expect(d.under(beside, { lift: 0 }, { lift: 60 })).toMatchObject({ loadId: "other", refused: "covered", coveredBy: "crate" });
    expect(d.under(beside, { lift: 990 }, { lift: 1060 })).toMatchObject({ loadId: "crate", refused: null });
  });

  it("isn't set down leaning", () => {
    const d = driver(model({ crate: crate(0, 6000) }));
    const { lift } = d.lift(pose(4500), 300);
    expect(d.shift(pose(4500), { lift, tilt: 5 }, { lift: 0, tilt: 5 })).toMatchObject({ obstacleId: "slab", standing: null });
    expect(d.shift(pose(4500), { lift, tilt: 0.5 }, { lift: 0, tilt: 0.5 })?.standing).not.toBeNull();
  });

  it("can be lifted again by the forks it was stood up on, which lean up into it", () => {
    const d = driver(model({ crate: crate(0, 6000) }));
    const { lift } = d.lift(pose(4500), 300);
    const rest = d.shift(pose(4500), { lift, tilt: 0.5 }, { lift: 0, tilt: 0.5 });
    if (!rest?.standing) throw new Error("it should stand");
    d.loads.set("crate", rest.standing);
    const at = { lift: lift * (1 - rest.share), tilt: 0.5 };
    expect(d.under(pose(4500), at, { ...at, lift: at.lift + 12 })).toMatchObject({ loadId: "crate", share: 0, refused: null });
    expect(d.vouches(pose(4500), at, { ...at, lift: at.lift + 12 })).toBe(true);
    // Going down they lift nothing.
    expect(d.under(pose(4500), at, { ...at, lift: 0 })).toBeNull();
  });

  it("says what it would go into as it stands up", () => {
    // Half a degree back, the top of a crate 1,000 high is 9 mm behind its foot. The wall is 7 mm short of where the top will be, and above the foot.
    const wall = (y: number): Thing => ({ at: [0, y, 0], boxes: [box([0, 100, 1500], [3000, 200, 1500])] });
    const rest = (y: number) => {
      const d = driver(model({ crate: crate(0, 6000), wall: wall(y) }));
      const { lift } = d.lift(pose(4500), 100);
      return d.shift(pose(4000), { lift, tilt: 0.5 }, { lift: 0, tilt: 0.5 });
    };
    expect(rest(5993)).toMatchObject({ obstacleId: "slab", blockedBy: "wall" });
    expect(rest(6010)).toMatchObject({ obstacleId: "slab", blockedBy: null });
  });
});

// An exact 0.5 mm sheet and 0.2 mm strip are both valid authored boxes.
it("does not lift a held thin sheet through an exact thin obstruction between looks", () => {
  const thin: Thing = { at: [0, 6000, 100], boxes: [box([0, 0, 0.25], [1200, 1000, 0.5])], load: true };
  const strip: Thing = { at: [500, 6000, 105.6], boxes: [box([0, 0, 0], [100, 100, 0.2])] };
  const d = driver(model({ crate: thin, strip }));
  const at = pose(4500);
  const from = d.lift(at, 0);
  const met = d.shift(at, from, { lift: from.lift + 20 });
  expect(met).toMatchObject({ obstacleId: "strip", down: false });
  expect((met?.share ?? NaN) * 20).toBeCloseTo(5, 3);
});

it("finds a thin obstruction when the lift travels at a changing speed", () => {
  const thin: Thing = { at: [0, 6000, 100], boxes: [box([0, 0, 0.25], [1200, 1000, 0.5])], load: true };
  const strip: Thing = { at: [500, 6000, 105.6], boxes: [box([0, 0, 0], [100, 100, 0.2])] };
  const m = model({ crate: thin, strip });
  const d = driver(m), at = pose(4500), from = d.lift(at, 0);
  // The stroke crosses (5, 5.7) mm between the samples at t=.4 (4.16 mm) and t=.5 (6 mm).
  const travel = (t: number) => 4 * t + 16 * t * t;
  const met = openDrive(m, "truck")?.forks?.shift({
    pose: at, upMm: 0, nearIds: Object.keys(m.elements), loads: d.loads,
    valuesAt: (t) => ({ lift: from.lift + travel(t) }),
  }, "crate");
  expect(met).toMatchObject({ obstacleId: "strip", down: false });
  expect(travel(met?.share ?? NaN)).toBeCloseTo(5, 3);
});

it("finds a pin crossed by a thin tilted sheet even when both ends of the tilt are clear", () => {
  const sheet: Thing = { at: [0, 6000, 100], boxes: [box([0, 0, 0.125], [1200, 1000, 0.25])], load: true };
  // The tilt pivot on this truck is at y=5400. A point in the raised sheet 600 mm
  // ahead of it and 200.125 mm up passes through the pin after 1.2 degrees.
  const a = 1.2 * Math.PI / 180;
  const pin: Thing = { at: [500, 5400 + 600 * Math.cos(a) - 200.125 * Math.sin(a), 600 * Math.sin(a) + 200.125 * Math.cos(a)],
    boxes: [box([0, 0, 0], [20, 0.125, 0.125])] };
  const d = driver(model({ crate: sheet, pin }));
  const at = pose(4500);
  const held = d.lift(at, 100);
  const tilt = (deg: number) => d.shift(at, { ...held, tilt: 0 }, { ...held, tilt: deg });
  const prefix = tilt(1.2), full = tilt(6);
  if (!prefix || !full) throw new Error("Expected a stop during both tilts");
  expect(prefix.obstacleId).toBe("pin");
  expect(full.obstacleId).toBe("pin");
  expect(full.share * 6).toBeCloseTo(prefix.share * 1.2, 4);
});

it("stops on a brief corner crossing between tilt samples", () => {
  const sheet: Thing = { at: [0, 6000, 100], boxes: [box([0, 0, 200], [1200, 1000, 400])], load: true };
  const a = 0.0425 * Math.PI / 180;
  const pin: Thing = { at: [500, 5400 + 1100 * Math.cos(a) - 600 * Math.sin(a) + 9.98, 1100 * Math.sin(a) + 600 * Math.cos(a) + 9.98],
    boxes: [box([0, 0, 0], [20, 20, 20])] };
  const d = driver(model({ crate: sheet, pin }));
  const at = pose(4500);
  const held = d.lift(at, 100);
  const tilt = (deg: number) => d.shift(at, { ...held, tilt: 0 }, { ...held, tilt: deg });
  const prefix = tilt(0.0425), full = tilt(0.08);
  expect(prefix?.obstacleId).toBe("pin");
  expect(full?.obstacleId).toBe("pin");
  expect((full?.share ?? NaN) * 0.08).toBeCloseTo(0.041458, 4);
});

// Found by a separate checker that sampled each way finely. Each crate below ends a normal frame clear of what it went through.
describe("what a crate goes into and out of again within one frame", () => {
  const post = (x: number, y: number, deg: number): Thing => ({ at: [x, y, 0], deg, boxes: [box([0, 0, 1500], [100, 100, 3000])] });

  it("stops a turn that clips the corner of a post slowly", () => {
    // 100 mm ahead while it turns 4 degrees left. The post starts 0.012 off the crate's side, is 1.39 into it after two fifths of the way, and is behind it from half way on.
    const d = driver(model({ crate: crate(0, 6000), post: post(-622.14, 5452.88, 48.7) }));
    const values = d.lift(pose(4500), 300), t = 2 * Math.PI / 180;
    expect(d.step(pose(4500), pose(4500 + 100 * Math.cos(t), 100 * Math.sin(t), 4), values)).toMatchObject({ obstacleId: "post", loadId: "crate" });
    // Further out, it is passed.
    const past = driver(model({ crate: crate(0, 6000), post: post(-660, 5452.88, 48.7) }));
    expect(past.step(pose(4500), pose(4500 + 100 * Math.cos(t), 100 * Math.sin(t), 4), past.lift(pose(4500), 300))).toBeNull();
  });

  it("stops on a jerk of the forks in the middle of a lift", () => {
    // Between two quarters of the way the mast jerks forward and back, and the crate's far face goes 17 further out than on the way there or after.
    const m = model({ crate: crate(0, 6000), wall: { at: [0, 6505, 0], boxes: [box([0, 100, 1500], [3000, 200, 3000])] } }), d = driver(m);
    d.lift(pose(4500), 0);
    const met = openDrive(m, "truck")?.forks?.shift({ pose: pose(4500), upMm: 0, nearIds: Object.keys(m.elements), loads: d.loads, valuesAt: (t) => ({ lift: 400 + 70 * t, tilt: -Math.max(0, 1 - Math.abs(t - 0.37) * 10) }) }, "crate");
    expect(met).toMatchObject({ obstacleId: "wall" });
    expect(met?.share).toBeGreaterThan(0.27);
    expect(met?.share).toBeLessThan(0.37);
  });

  it("goes no deeper into a strip thinner than it already is in it", () => {
    // All 0.3 of the strip is just inside the crate's far face, 6,500 ahead.
    const strip: Thing = { at: [0, 6499.8, 0], boxes: [box([0, 0, 800], [100, 0.3, 100])] };
    const d = driver(model({ crate: crate(0, 6000), strip }));
    const held = { lift: 10 };
    d.loads.set("crate", d.under(pose(4500), { lift: 0 }, { lift: 40 })?.place as LoadPlace);
    expect(d.step(pose(4500), pose(4510), held)).toMatchObject({ obstacleId: "strip", share: 0 });
    expect(d.step(pose(4500), pose(4400), held)).toBeNull();
  });

  it("stops a tilt that slips the crate's near bottom edge past a 1 mm bar", () => {
    // The bar runs right across, 0.87 under the crate. The edge is 0.04 into it a while before the end of a tenth of a second's tilt.
    const bar: Thing = { at: [0, 5504.785, 588.628], boxes: [box([0, 0, 0], [2000, 1, 1])] };
    const d = driver(model({ crate: { at: [0, 6000, 100], boxes: [box([0, 0, 500], [1200, 1000, 1000])], load: true }, bar }));
    d.lift(pose(4500), 0);
    expect(d.shift(pose(4500), { lift: 500, tilt: 0 }, { lift: 500, tilt: -0.8 })).toMatchObject({ obstacleId: "bar" });
  });
});

it("finds a late corner crossing after a long close pass when leveling the forks", () => {
  const sheet: Thing = { at: [0, 5937.5, 100], boxes: [box([0, 0, 200], [1200, 1125, 400])], load: true };
  // The near top edge is 25 mm behind the pivot and 3,000 mm up. It clips
  // the pin by 0.001 mm at three quarters of the way back to level.
  const a = 0.0075 * Math.PI / 180;
  const y = 5400 - 25 * Math.cos(a) - 3000 * Math.sin(a);
  const z = 3000 * Math.cos(a) - 25 * Math.sin(a);
  const level = (raise: number) => {
    const pin: Thing = { at: [500, y - 9.999, z + 9.999 + raise], boxes: [box([0, 0, 0], [20, 20, 20])] };
    const d = driver(model({ crate: sheet, pin })), at = pose(4500);
    const held = d.lift(at, 2500);
    return (tilt: number) => d.shift(at, { ...held, tilt: 0.03 }, { ...held, tilt });
  };
  const move = level(0);
  const prefix = move(0.0075), full = move(0);
  expect(prefix?.obstacleId).toBe("pin");
  expect(full?.obstacleId).toBe("pin");
  expect(full?.share).toBeCloseTo((prefix?.share ?? NaN) * 0.75, 3);
  expect(level(0.05)(0)).toMatchObject({ share: 1, obstacleId: null });
});

it("finds a thin pin when the tilt speeds up near the end of travel", () => {
  const sheet: Thing = { at: [0, 6000, 100], boxes: [box([0, 0, 0.125], [1200, 1000, 0.25])], load: true };
  const tilt = (t: number) => 6 * t ** 8;
  const a = tilt(58.5 / 59) * Math.PI / 180;
  const pin: Thing = { at: [500, 5400 + 600 * Math.cos(a) - 200.125 * Math.sin(a), 600 * Math.sin(a) + 200.125 * Math.cos(a)],
    boxes: [box([0, 0, 0], [20, 0.125, 0.125])] };
  const m = model({ crate: sheet, pin }), d = driver(m), at = pose(4500);
  const held = d.lift(at, 100);
  const met = openDrive(m, "truck")?.forks?.shift({
    pose: at, upMm: 0, nearIds: Object.keys(m.elements), loads: d.loads,
    valuesAt: (t) => ({ ...held, tilt: tilt(t) }),
  }, "crate");
  expect(met?.obstacleId).toBe("pin");
  expect(met?.share).toBeGreaterThan(58 / 59);
  expect(met?.share).toBeLessThan(58.5 / 59);
});

describe("a carried crate that swings out and back", () => {
  const swing = (gap: number, rise: number, drift = 0) => {
    const m = model({ crate: crate(0, 6000), wall: { at: [0, 6500 + gap, 0], boxes: [box([0, 50, 1500], [3000, 100, 3000])] } });
    const d = driver(m);
    d.lift(pose(4500), 0);
    return openDrive(m, "truck")?.forks?.shift({
      pose: pose(4500), upMm: 0, nearIds: Object.keys(m.elements), loads: d.loads,
      valuesAt: (t) => ({ lift: 410 + rise * t, tilt: drift * t - 2 * Math.max(0, 1 - Math.abs(t - 0.358) / 0.22) }),
    }, "crate");
  };

  it.each([0, 6, -6])("sees a wall outside the endpoint search box over %d mm of lift", (rise) => {
    // At peak tilt the top corner travels 1400 sin(2°) + 1100 (cos(2°) - 1) ≈ 48.19 mm.
    const hit = swing(48, rise);
    expect(hit?.obstacleId).toBe("wall");
    expect(hit?.share).toBeGreaterThan(0.35);
    expect(hit?.share).toBeLessThan(0.358);
    expect(swing(48.5, rise)).toMatchObject({ share: 1, obstacleId: null });
  });

  it("still sees the swing if the mast finishes slightly tilted", () => {
    expect(swing(46, 6, 0.02)?.obstacleId).toBe("wall");
    expect(swing(49, 6, 0.02)).toMatchObject({ share: 1, obstacleId: null });
  });

  it("finds a short crossing between the original even looks", () => {
    // A 70 mm rise brings the peak excursion to 49.1 mm. Both nearest 2 mm looks fall short.
    expect(swing(49, 70)?.obstacleId).toBe("wall");
    expect(swing(49.3, 70)).toMatchObject({ share: 1, obstacleId: null });
  });
});

// The viewer interpolates one control linearly; the model's formula can move
// the forks out and back during that interval, even where the end pose is identical.
it("does not lose the first contact of a returning formula-driven tilt", () => {
  const move = (end: number, wallY = 6505) => {
    const wall: Thing = { at: [0, wallY, 0], boxes: [box([0, 100, 1500], [3000, 200, 3000])] };
    const d = driver(model({ crate: crate(0, 6000), wall }, { tiltFormula: "-4 * tilt * (1 - tilt)" }));
    const held = d.lift(pose(4500), 400);
    return d.shift(pose(4500), { ...held, tilt: 0 }, { ...held, tilt: end });
  };
  // In this fixture the far edge is 1100 from the tilt axis and the top
  // corner is 1400 above it; independent bracket for the 5mm wall gap.
  const first = (q: number) => {
    const a = 4 * q * (1 - q) * Math.PI / 180;
    return 1100 * Math.cos(a) + 1400 * Math.sin(a);
  };
  expect(first(0.05416)).toBeLessThan(1105);
  expect(first(0.05417)).toBeGreaterThan(1105);
  for (const end of [0.25, 0.9999, 1]) {
    const met = move(end);
    expect(met).toMatchObject({ obstacleId: "wall" });
    expect((met?.share ?? NaN) * end).toBeCloseTo(0.054165, 4);
  }
  expect(move(0)).toMatchObject({ share: 1, obstacleId: null });
  expect(move(1, 6560)).toMatchObject({ share: 1, obstacleId: null });
});

// The knob advances linearly, but a prismatic joint formula adds 100 mm of
// lift and returns. A very small net mast rotation must not hide that lift.
it("sees the sampled lift detour of a turning mast", () => {
  const move = (roofZ: number, peak = 100) => {
    const m = model({ crate: crate(0, 6000), roof: { at: [0, 6000, roofZ], boxes: [box([0, 0, 50], [3000, 3000, 100])] } },
      { liftFormula: `lift + ${peak * 40000} * tilt * (0.01 - tilt)` });
    const d = driver(m), held = d.lift(pose(4500), 400);
    return d.shift(pose(4500), { ...held, tilt: 0 }, { ...held, tilt: 0.01 });
  };
  const top = (q: number) => {
    const a = q * 0.01 * Math.PI / 180;
    return (1400 + 400 * q * (1 - q)) * Math.cos(a) + 1100 * Math.sin(a);
  };
  expect(top(0.05275)).toBeLessThan(1420);
  expect(top(0.05276)).toBeGreaterThan(1420);
  expect(top(0.5)).toBeGreaterThan(1500);
  const met = move(1420);
  expect(met).toMatchObject({ obstacleId: "roof" });
  expect(met!.share).toBeGreaterThan(0.05275);
  expect(met!.share).toBeLessThan(0.05276);
  expect(move(1510)).toMatchObject({ share: 1, obstacleId: null });
  expect(move(1420, 0)).toMatchObject({ share: 1, obstacleId: null });
});

it("checks an excursion at an already sampled sixth, not just dyadic midpoints", () => {
  const move = (gap: number) => {
    const m = model({ crate: crate(0, 6000), wall: { at: [0, 6500 + gap, 0], boxes: [box([0, 50, 1500], [3000, 100, 3000])] } },
      { tiltFormula: "-2 * max(0, 1 - abs(tilt - 1/6) / 0.001)" });
    const d = driver(m), held = d.lift(pose(4500), 400);
    return d.shift(pose(4500), { ...held, tilt: 0 }, { ...held, tilt: 1 });
  };
  // Independent bracket before the peak: y = 1100 cos(a) + 1400 sin(a).
  const reach = (q: number) => {
    const a = 2 * Math.max(0, 1 - Math.abs(q - 1 / 6) / 0.001) * Math.PI / 180;
    return 1100 * Math.cos(a) + 1400 * Math.sin(a) - 1100;
  };
  for (const [gap, lo, hi] of [[25, 0.166181, 0.166182], [48, 0.166662, 0.166663]]) {
    expect(reach(lo!)).toBeLessThan(gap!);
    expect(reach(hi!)).toBeGreaterThan(gap!);
    const hit = move(gap!);
    expect(hit).toMatchObject({ obstacleId: "wall" });
    expect(hit!.share).toBeGreaterThan(lo!);
    expect(hit!.share).toBeLessThan(hi!);
  }
  expect(reach(1/6)).toBeLessThan(49);
  expect(move(49)).toMatchObject({ share: 1, obstacleId: null });
});

describe("a truck with a curved piece, which Moves can't read whole", () => {
  /** The same truck with a six-sided piece from 2,000 to 2,300 high, 1,100 ahead at most: on its body, or on the forks. */
  const curved = (m: ModelState, on: "body" | "forks" | { readonly skin: "ground" | "forks" }): ModelState => {
    const type = m.elements["truck-type"] as unknown as { definition: { model: { bodies: { id: string; features: string[] }[]; sketches: object[]; profiles: object[]; features: object[] } } };
    const { model: truck } = type.definition;
    const corners = [0, 60, 120, 180, 240, 300].map((deg) => [100 * Math.cos((deg * Math.PI) / 180), 1000 + 100 * Math.sin((deg * Math.PI) / 180)] as const);
    const skin = typeof on === "object";
    const feature = skin ? { kind: "skin", id: "hex_s", name: "hex", operation: "join", follow: [on.skin], patches: [{ rings: [2000, 2300].map((z) => ({ points: corners.flatMap(([x, y]) => [x, y, z]) })) }] } : { kind: "extrude", id: "hex_s", name: "hex", operation: "join", profile: "hex_p", start: 2000, end: 2300 };
    const changed = {
      ...truck,
      ...(skin ? {} : {
        sketches: [...truck.sketches, { id: "hex", name: "hex", plane: "base", points: corners.map(([u, v], i) => ({ id: `hex_${i}`, u, v })), entities: corners.map((_, i) => ({ kind: "line", id: `hex_e${i}`, a: `hex_${i}`, b: `hex_${(i + 1) % 6}` })), constraints: corners.map(([u, v], i) => ({ kind: "fix", point: `hex_${i}`, u, v })) }],
        profiles: [...truck.profiles, { id: "hex_p", name: "hex", sketch: "hex", outer: { edges: corners.map((_, i) => `hex_e${i}`) } }],
      }),
      features: [...truck.features, feature],
      bodies: truck.bodies.map((b) => (b.id === "forks" && on === "forks" ? { ...b, features: [...b.features, "hex_s"] } : b)),
    };
    return { ...m, elements: { ...m.elements, "truck-type": { ...type, definition: { ...type.definition, model: changed } } as unknown as BimElement } };
  };

  it("lifts as the plain one does, since its forks can be read by themselves", () => {
    const m = model({ crate: crate(0, 6000) }), args = [pose(4500), { lift: 0 }, { lift: 40 }] as const;
    const plain = driver(m).under(...args), met = driver(curved(m, "body")).under(...args);
    expect(plain).toMatchObject({ loadId: "crate", refused: null, place: { on: "truck" } });
    expect(met).toEqual(plain);
  });

  it("proves nothing of the truck itself, only of its load", () => {
    const wall: Thing = { at: [0, 9000, 0], boxes: [box([0, 0, 1500], [4000, 100, 3000])] };
    const m = model({ crate: crate(0, 6000), wall }), d = driver(curved(m, "body"));
    // Empty, the plain truck's forks meet the wall's face at 8,950, 6,950 on. Of this one nothing is said.
    const [from, to] = [pose(6900), pose(7000)];
    expect(driver(m).step(from, to, { lift: 1500 })).toMatchObject({ obstacleId: "wall" });
    expect(d.step(from, to, { lift: 1500 })).toBeNull();
    // Its load is still read exactly: its far face is 500 past its middle, so 2,000 ahead of the truck.
    const values = d.lift(pose(4500), 300);
    expect(d.step(from, to, values)).toMatchObject({ obstacleId: "wall", loadId: "crate" });
  });

  it("is never called clear by a check of the truck, even with nothing in its way", () => {
    const ahead = (m: ModelState) => checkStraightMove(m, { partId: "truck", kind: "slide", localAxis: [0, 1, 0], fromMm: 0, toMm: 1000 }, []);
    const m = model({ crate: crate(9000, 6000) });
    expect(ahead(m).state).toBe("clear");
    const answer = ahead(curved(m, "body"));
    expect(answer.state).toBe("not-proven");
    expect(answer.unresolved.length).toBeGreaterThan(0);
  });

  it("lifts nothing when the curved piece is on its forks, or a surface follows them", () => {
    const forks = (on: Parameters<typeof curved>[1]) => openDrive(curved(model({ crate: crate(0, 6000) }), on), "truck")?.forks;
    expect([forks("forks"), forks({ skin: "forks" })]).toEqual([null, null]);
    expect(forks({ skin: "ground" })?.reads("crate")).toBe(true);
  });
});

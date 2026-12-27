/** @jest-environment node */
// A box 1 m wide and 2 m long to drive, its front toward +y and its middle where it is placed, so every stop is arithmetic.
import { DEFAULT_SETTINGS, partDefinition, type BimElement, type DrivePose, type ModelState } from "@permitzip/bim-kernel";
import { openDrive } from "../src";

type Triple = readonly [number, number, number];
const rec = (id: string, kind: string, data: object) => ({ id, kind, version: 1, authoredRev: {}, partition: { level: "floor" }, ...data }) as unknown as BimElement;
const typeOf = (id: string, primitive: object, drives = false) => rec(id, "part_type", { definition: partDefinition("Test", {
  typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [primitive as never], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" },
  ...(drives ? { behaviors: [{ kind: "drive", name: "Cart", seat: { x: 0, y: 0, z: 800 }, topSpeedMmPerSec: 4000, accelerationMmPerSec2: 4000, turnDegPerSec: 90 }] } : {}),
}) });
const box = (center: Triple, size: Triple) => ({ kind: "box", center, size });
/** Things are given in the world. The cart stands at `at`, turned `deg`. */
function model(things: Record<string, object>, { at = [0, 0], deg = 0, cart = box([0, 0, 500], [1000, 2000, 1000]) }: { at?: readonly [number, number]; deg?: number; cart?: object } = {}): ModelState {
  const place = (id: string, typeId: string, [x, y]: readonly [number, number], rotationDeg = 0) => rec(id, "part", { typeId, position: { x, y }, offsetMm: 0, levelId: "floor", rotationDeg, values: {}, mark: id });
  const elements = [rec("floor", "level", { name: "floor", elevationMm: 0 }), typeOf("cart-type", cart, true), place("cart", "cart-type", at, deg),
    ...Object.entries(things).flatMap(([id, shape]) => [typeOf(`${id}-type`, shape), place(id, `${id}-type`, [0, 0])])];
  return { modelId: "drive", revision: 1 as ModelState["revision"], elements: Object.fromEntries(elements.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
}
const pose = (xMm: number, yMm = 0, headingDeg = 0): DrivePose => ({ xMm, yMm, headingDeg });
/** One step past everything in the model, unless told what is near. */
function step(m: ModelState, from: DrivePose, to: DrivePose, near: readonly string[] = Object.keys(m.elements)) {
  const drive = openDrive(m, "cart");
  if (!drive) throw new Error("the cart should drive");
  return drive.step(from, to, {}, 0, near);
}
const wall = box([0, 5000, 500], [4000, 200, 1000]);

describe("driving a part step by step", () => {
  it("stops where the two faces meet, however long the step, and names both", () => {
    // Its front is 1,000 ahead and the wall's face 4,900: 3,900 to go.
    for (const [from, to] of [[0, 8000], [3850, 3950], [3899, 3901]] as const) {
      const met = step(model({ wall }), pose(from), pose(to));
      expect(met).toMatchObject({ obstacleId: "wall", piece: "Cart" });
      const stops = from + (met?.share ?? NaN) * (to - from);
      expect(stops).toBeLessThanOrEqual(3900);
      expect(stops).toBeGreaterThan(3899.99);
    }
  });

  it("answers the same turned and far from the origin", () => {
    const [x, y, t] = [60_000, 520_000, 37 * Math.PI / 180];
    const m = model({}, { at: [x, y], deg: 37 });
    const ahead = 5000;
    const placed = rec("post", "part", { typeId: "post-type", position: { x: x - Math.sin(t) * ahead, y: y + Math.cos(t) * ahead }, offsetMm: 0, levelId: "floor", rotationDeg: 37, values: {}, mark: "post" });
    const met = step({ ...m, elements: { ...m.elements, "post-type": typeOf("post-type", box([0, 50, 500], [1000, 100, 1000])), post: placed } }, pose(3950), pose(4050));
    expect(met?.obstacleId).toBe("post");
    expect(3950 + (met?.share ?? NaN) * 100).toBeCloseTo(4000, 1);
  });

  it("isn't fooled by something thinner than a step", () => {
    const met = step(model({ sheet: box([0, 5000, 500], [4000, 2, 1000]) }), pose(3950), pose(4050));
    expect(3950 + (met?.share ?? NaN) * 100).toBeCloseTo(3999, 1);
  });

  it("finds what the tail swings into in a turn", () => {
    // Turning left where it stands, its rear corner (1,000 behind, 500 to the side) goes round at 1,118 toward a face 1,100 behind.
    const met = step(model({ post: box([0, -1200, 500], [4000, 200, 1000]) }), pose(0), pose(0, 0, 40));
    const corner = Math.hypot(1000, 500);
    // That corner starts 26.6 degrees to one side of straight back, and is 1,100 behind once only 10.3 are left.
    const meets = (Math.atan2(500, 1000) - Math.acos(1100 / corner)) * 180 / Math.PI;
    expect(met?.obstacleId).toBe("post");
    expect((met?.share ?? NaN) * 40).toBeCloseTo(meets, 1);
  });

  it("finds a corner in a driven curve", () => {
    const m = model({ post: box([-1300, 1500, 500], [200, 200, 1000]) });
    let at = pose(0), met = null;
    for (let i = 0; i < 40 && !met; i++) {
      const heading = at.headingDeg + 2, along = (at.headingDeg + 1) * Math.PI / 180;
      const next = pose(at.xMm + 40 * Math.cos(along), at.yMm + 40 * Math.sin(along), heading);
      met = step(m, at, next);
      if (!met) at = next;
    }
    expect(met).toMatchObject({ obstacleId: "post" });
  });

  it("slides along what it touches and off the floor it stands on, but goes no deeper", () => {
    // The kerb touches its right side, the slabs its underside, and the wall its front.
    const m = model({ kerb: box([600, 0, 500], [200, 9000, 1000]), slab: box([0, 0, -50], [9000, 2000, 100]), next: box([0, 5000, -50], [9000, 8000, 100]) });
    expect(step(m, pose(0), pose(100))).toBeNull();
    expect(step(m, pose(0), pose(3000))).toBeNull();
    expect(step(m, pose(0), pose(100, -5))).toMatchObject({ obstacleId: "kerb", share: 0 });
    expect(step(m, pose(0), pose(0, 5))).toBeNull();
    const parked = model({ wall: box([0, 1100, 500], [4000, 200, 1000]) });
    for (const by of [0.5, 100, 5000]) expect(step(parked, pose(0), pose(by))).toMatchObject({ obstacleId: "wall", share: 0 });
    expect(step(parked, pose(0), pose(-100))).toBeNull();
  });

  it("lets something out of what it was put inside", () => {
    const m = model({ crate: box([0, 1000, 500], [1000, 500, 1000]) });
    expect(step(m, pose(0), pose(100))).toBeNull();
  });

  it("goes over and under", () => {
    const m = model({ beam: box([0, 5000, 1100], [4000, 200, 199]), mat: box([0, 5000, -5], [4000, 200, 10]) });
    expect(step(m, pose(0), pose(8000))).toBeNull();
  });

  it("never stops for what it can't read exactly, isn't near, or isn't solid", () => {
    const m = model({ wall, post: { kind: "cylinder", axis: "z", center: [0, 3000, 500], radius: 100, height: 1000 } });
    expect(step(m, pose(0), pose(3500))).toBeNull();
    expect(step(m, pose(3850), pose(3950), ["floor", "cart", "gone", "wall-type"])).toBeNull();
  });

  it("follows the model it is opened in, and only drives what drives", () => {
    const nearer = box([0, 4000, 500], [4000, 200, 1000]);
    expect(8000 * (step(model({ wall: nearer }), pose(0), pose(8000))?.share ?? NaN)).toBeCloseTo(2900, 2);
    expect(openDrive(model({ wall }), "wall")).toBeNull();
    expect(openDrive(model({}), "gone")).toBeNull();
  });
});

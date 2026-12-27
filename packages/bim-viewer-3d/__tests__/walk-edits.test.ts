/**
 * The building changes round someone walking in it, in the whole viewer: they
 * keep their place, are never left inside anything, and go on with what they
 * were doing. Undo draws the model as it was, so it is an edit like any other.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import {
  DEFAULT_SETTINGS, exampleFoldingLeaves, partDefinition, planCommit, setPartMeshProvider, withUpgradePolicy,
  type ModelState, type PartDrive, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

const FLOOR = 0;
const BELOW = -3000;

const leaves = (seconds: number): PartTypeDefinition => ({
  ...exampleFoldingLeaves(),
  interactions: [{ id: "door", name: "Door", trigger: "use", seconds, states: [{ name: "Shut", action: "Shut", values: { fold_q: 0 } }, { name: "Open", action: "Open", values: { fold_q: 1 } }] }],
});
const LEAVES = leaves(0.2);
const HOW: PartDrive = {
  name: "Cart", seat: { x: 0, y: -200, z: 800 }, topSpeedMmPerSec: 4000, accelerationMmPerSec2: 4000, turnDegPerSec: 90,
  grips: { left: { kind: "bar", at: [-200, 300, 1050], out: [0, -1, 0], thicknessMm: 30 }, right: { kind: "bar", at: [200, 300, 1050], out: [0, -1, 0], thicknessMm: 30 } },
};

/** A solid block, 1 m by 2 m, that can be driven when it says how. Forward is its y. */
function block(drive?: PartDrive, heightMm = 1000): PartTypeDefinition {
  const at = [["a", -500, -1000], ["b", 500, -1000], ["c", 500, 1000], ["d", -500, 1000]] as const;
  return partDefinition("Test", {
    typeName: "Block", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
    ...(drive ? { behaviors: [{ kind: "drive", ...drive }] } : {}),
    model: {
      schema: 3, id: "block", referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [], bodies: [], joints: [],
      sketches: [{ id: "s", name: "s", plane: "base", points: at.map(([id, u, v]) => ({ id, u, v })), entities: [{ kind: "rectangle", id: "e", corners: ["a", "b", "c", "d"] }], constraints: [{ kind: "fix", point: "a", u: -500, v: -1000 }, { kind: "fix", point: "c", u: 500, v: 1000 }] }],
      profiles: [{ id: "p", name: "p", sketch: "s", outer: { edges: ["e"] } }],
      features: [{ kind: "extrude", id: "f", name: "f", operation: "join", profile: "p", start: 100, end: heightMm }],
    },
  });
}

type Plan = readonly [x: number, y: number];
type Command = { readonly type: string } & Readonly<Record<string, unknown>>;
const point = ([x, y]: Plan) => ({ x, y });
const wall = (elementId: string, start: Plan, end: Plan): Command =>
  ({ type: "create_element", elementId, levelId: "L1", kind: "wall", placement: { kind: "line", start: point(start), end: point(end) }, size: { thicknessMm: 300, heightMm: 2700 } });
const slab = (elementId: string, levelId: string, [x0, y0, x1, y1]: readonly [number, number, number, number]): Command =>
  ({ type: "create_element", elementId, levelId, kind: "slab", placement: { kind: "area", outline: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x, y })) }, size: { thicknessMm: 150 } });
const place = (partId: string, partType: PartTypeDefinition, position: Plan): Command =>
  ({ type: "place_part", partId, typeId: `${partId}-type`, partType, levelId: "L1", position: point(position), mark: partId });
const drop = (...ids: string[]): Command => ({ type: "delete_elements", ids, policy: "cascade" });
const move = (id: string, x: number, y: number): Command => ({ type: "move_elements", ids: [id], delta: { x, y } });
const raise = (levelId: string, elevationMm: number): Command => ({ type: "update_level", levelId, elevationMm });

const ALL = [-10_000, -10_000, 10_000, 10_000] as const;
const SITE: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: FLOOR },
  { type: "create_level", levelId: "L0", name: "Ground", elevationMm: BELOW },
  slab("floor", "L1", ALL),
  slab("lower", "L0", ALL),
  wall("far", [-9000, 9000], [9000, 9000]),
];

/** Someone standing at `at` and looking toward `to`, in a building they and others go on changing. */
function walkIn(at: Plan, to: Plan, ...built: readonly Command[]) {
  let model: ModelState = { modelId: "edits", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  let n = 0;
  const run = (commands: readonly Command[]) => {
    for (const command of commands) {
      const request = { idempotencyKey: `edit-${++n}`, baseRevision: model.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command } as unknown as Parameters<typeof planCommit>[2];
      const done = withUpgradePolicy(() => true, () => planCommit(model, [], request, () => "2026-12-24T00:00:00.000Z", []));
      if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
      model = done.model;
    }
  };
  run([...SITE, ...built]);
  const { viewer, pass, dispose } = headlessViewer(ModelViewer3D);
  viewer.setAuthored(model);
  const scene = ([x, y]: Plan) => ({ x: x / 1000, y: FLOOR / 1000, z: -y / 1000 });
  viewer.dropIntoGameWalk(scene(at), scene(to));
  let hint = "";
  viewer.startWalkUse((said) => { hint = said ?? ""; });
  const { gameWalk, walkPlay, walkUse } = viewer as unknown as {
    gameWalk: { pose(): { x: number; y: number; z: number; yaw: number; pitch: number }; isRiding(): boolean; adopt(pose: object): void };
    walkUse: { hands: { hands: readonly { busy(): boolean }[] } };
    walkPlay: { play: { valuesOf(id: string): Readonly<Record<string, unknown>> } };
  };
  pass(0.3);
  const key = (type: "keydown" | "keyup", code: string) => window.dispatchEvent(new KeyboardEvent(type, { code, key: code.replace("Key", ""), cancelable: true }));
  const walk = {
    pass,
    hint: () => hint,
    where: () => { const { x, y, z } = gameWalk.pose(); return { x: Math.round(x * 1000), y: Math.round(-z * 1000), foot: Math.round(y * 1000) + 0 }; },
    driving: () => gameWalk.isRiding(),
    look: (yaw: number, pitch: number) => { gameWalk.adopt({ ...gameWalk.pose(), yaw, pitch }); pass(0.2); },
    /** How many hands are on something. */
    holding: () => walkUse.hands.hands.filter((hand) => hand.busy()).length,
    stateOf: (id: string) => walkPlay.play.valuesOf(id),
    hold: (code: string, seconds: number) => { key("keydown", code); pass(seconds); key("keyup", code); pass(0.1); },
    tap: (code: string) => { key("keydown", code); key("keyup", code); pass(0.1); },
    /** One saved change, drawn and lived with for half a second. The answer puts the model back as undo does. */
    edit(...commands: readonly Command[]) {
      const before = model;
      run(commands);
      viewer.setAuthored(model);
      pass(0.5);
      return () => { model = before; viewer.setAuthored(before); pass(0.5); };
    },
    close: () => { if (open.delete(dispose)) dispose(); },
  };
  open.add(dispose);
  return walk;
}
const open = new Set<() => void>();
afterEach(() => { for (const close of open) close(); open.clear(); });

const apart = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe("something new stands where they do", () => {
  it.each([
    ["a wall across the way they face", wall("new", [-3000, 0], [3000, 0]), ({ y }: { y: number }) => Math.abs(y) - 150],
    ["a wall along the way they face", wall("new", [0, -3000], [0, 3000]), ({ x }: { x: number }) => Math.abs(x) - 150],
    ["a wall at an angle", wall("new", [-2000, -2000], [2000, 2000]), ({ x, y }: { x: number; y: number }) => Math.abs(x - y) * Math.SQRT1_2 - 150],
    ["a part", place("new", block(), [0, 0]), ({ x, y }: { x: number; y: number }) => Math.max(Math.abs(x) - 500, Math.abs(y) - 1000)],
  ])("%s", (_, made, clearOf) => {
    const me = walkIn([0, 0], [0, 5000]);
    const undo = me.edit(made);
    const at = me.where();
    // Beside it with their body clear, and still on the same floor.
    expect(clearOf(at)).toBeGreaterThanOrEqual(200);
    expect(apart(at, { x: 0, y: 0 })).toBeLessThanOrEqual(1000);
    expect(at.foot).toBe(FLOOR);
    undo();
    // Nobody is moved because something went.
    expect(me.where()).toEqual(at);
  });

  it("never lands them on the far side of another wall", () => {
    const me = walkIn([0, 0], [0, 5000], wall("near", [-3000, 500], [3000, 500]));
    me.edit(wall("new", [-3000, 0], [3000, 0]));
    expect(me.where().y).toBeLessThanOrEqual(-350);
  });

  it("leaves them alone when it is built somewhere else", () => {
    const me = walkIn([0, 0], [0, 5000]);
    const at = me.where();
    me.edit(wall("new", [-3000, 800], [3000, 800]));
    expect(me.where()).toEqual(at);
  });
});

describe("the floor under them", () => {
  it.each([[500], [1200], [300], [-300]])("moves %i mm and they stay on it", (by) => {
    const me = walkIn([0, 0], [0, 5000]);
    const undo = me.edit(raise("L1", FLOOR + by));
    expect(me.where()).toEqual({ x: 0, y: 0, foot: FLOOR + by });
    undo();
    expect(me.where()).toEqual({ x: 0, y: 0, foot: FLOOR });
  });

  it("goes, and they land on the one below and walk on", () => {
    const me = walkIn([0, 0], [0, 5000]);
    me.edit(drop("floor"));
    expect(me.where()).toEqual({ x: 0, y: 0, foot: BELOW });
    me.hold("KeyW", 0.5);
    expect(me.where().y).toBeGreaterThan(500);
  });

  it("goes with nothing below, and they don't fall for ever", () => {
    const me = walkIn([0, 0], [0, 5000]);
    me.edit(drop("floor", "lower"));
    me.pass(1);
    expect(me.where().foot).toBe(FLOOR);
  });

  it("is a part they stand on, and it goes", () => {
    const me = walkIn([0, 0], [0, 5000], place("block", block(undefined, 400), [0, 0]));
    expect(me.where().foot).toBe(FLOOR + 400);
    me.edit(drop("block"));
    expect(me.where()).toEqual({ x: 0, y: 0, foot: FLOOR });
  });
});

describe("a wall in front of them", () => {
  it("lets them through once it is gone", () => {
    const me = walkIn([0, 0], [0, 5000], wall("new", [-3000, 1000], [3000, 1000]));
    me.hold("KeyW", 0.6);
    expect(me.where().y).toBeLessThan(850);
    me.edit(drop("new"));
    me.hold("KeyW", 0.6);
    expect(me.where().y).toBeGreaterThan(1200);
  });
});

describe("a part they use", () => {
  it("stays as they left it through edits, and starts again once it is deleted", () => {
    const me = walkIn([1900, 700], [1900, 5000], place("leaves", LEAVES, [0, 2000]));
    me.tap("KeyE");
    me.pass(0.4);
    const opened = { fold_q: 1 };
    expect(me.stateOf("leaves")).toEqual(opened);
    me.edit(move("far", 0, 100));
    expect(me.stateOf("leaves")).toEqual(opened);
    me.edit(move("leaves", 0, 100));
    expect(me.stateOf("leaves")).toEqual(opened);
    const undo = me.edit(drop("leaves"));
    expect(me.stateOf("leaves")).toEqual({});
    undo();
    me.tap("KeyE");
    me.pass(0.4);
    expect(me.stateOf("leaves")).toEqual(opened);
  });
});

describe("a part their hand is on", () => {
  const holding = (y = 1100) => {
    const me = walkIn([1900, y], [1900, 5000], place("leaves", leaves(4), [0, 2000]));
    me.tap("KeyE");
    me.pass(0.5);
    expect(me.holding()).toBe(1);
    return me;
  };

  it("is held as it opens, for as long as an arm reaches it", () => {
    const near = holding();
    near.pass(1.5);
    expect(near.holding()).toBe(1);
    near.pass(1.5);
    expect(near.holding()).toBe(0);
    near.close();
    const back = holding(700);
    back.pass(0.5);
    expect(back.holding()).toBe(0);
  });

  it.each([["is moved", move("leaves", 0, 100)], ["is deleted", drop("leaves")]])("%s, and they let go", (_, change) => {
    const me = holding();
    const undo = me.edit(change);
    expect(me.holding()).toBe(0);
    undo();
    expect(me.holding()).toBe(0);
  });
});

describe("a part they drive", () => {
  const start = (...built: readonly Command[]) => {
    const me = walkIn([0, 0], [1500, 0], place("cart", block(HOW), [1500, 0]), ...built);
    me.look(-Math.PI / 2, -0.55);
    me.tap("KeyE");
    me.pass(0.5);
    expect(me.driving()).toBe(true);
    me.hold("KeyW", 0.5);
    me.pass(2);
    return me;
  };

  it("goes on where it is while others build", () => {
    const me = start();
    const at = me.where();
    expect(at.y).toBeGreaterThan(200);
    me.edit(move("far", 0, 100));
    expect(me.driving()).toBe(true);
    expect(me.where()).toEqual(at);
    me.hold("KeyW", 0.5);
    expect(me.where().y).toBeGreaterThan(at.y + 200);
  });

  it("keeps its speed through an edit", () => {
    const driven = (during: (me: ReturnType<typeof start>) => void) => {
      const me = start();
      const from = me.where().y;
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW", key: "W" }));
      me.pass(0.25);
      during(me);
      window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyW", key: "W" }));
      const to = me.where().y;
      me.close();
      return to - from;
    };
    const alone = driven((me) => me.pass(0.5));
    expect(alone).toBeGreaterThan(500);
    expect(driven((me) => me.edit(move("far", 0, 100)))).toBe(alone);
  });

  it("is moved, and they go with it", () => {
    const me = start();
    const at = me.where();
    expect(me.holding()).toBe(2);
    me.edit(move("cart", 700, 0));
    expect(me.driving()).toBe(true);
    expect(me.holding()).toBe(2);
    expect(me.where()).toEqual({ ...at, x: at.x + 700 });
  });

  it("drives another way from now on, from where it had got to", () => {
    const me = start();
    const at = me.where();
    me.edit({ type: "set_part_type", partIds: ["cart"], typeId: "faster", partType: block({ ...HOW, topSpeedMmPerSec: 6000 }) });
    expect(me.driving()).toBe(true);
    expect(me.where()).toEqual(at);
    me.hold("KeyW", 0.5);
    expect(me.where().y).toBeGreaterThan(at.y + 200);
  });

  it("can't be driven any more, and they stand beside it", () => {
    const me = start();
    me.edit({ type: "set_part_type", partIds: ["cart"], typeId: "plain", partType: block() });
    expect(me.driving()).toBe(false);
    const at = me.where();
    expect(Math.max(Math.abs(at.x - 1500) - 500, Math.abs(at.y) - 1000)).toBeGreaterThanOrEqual(200);
    expect(at.foot).toBe(FLOOR);
  });

  it("is deleted, and they stand where it was", () => {
    const me = start();
    me.edit(drop("cart"));
    expect(me.driving()).toBe(false);
    expect(me.holding()).toBe(0);
    expect(me.where().foot).toBe(FLOOR);
    const at = me.where();
    me.hold("KeyW", 0.5);
    expect(apart(me.where(), at)).toBeGreaterThan(300);
  });

  it("is caught by a new wall, and can still get out", () => {
    const me = start();
    const at = me.where();
    me.edit(wall("new", [-3000, at.y + 500], [3000, at.y + 500]));
    me.hold("KeyS", 1);
    expect(me.where().y).toBeLessThan(at.y - 500);
  });
});

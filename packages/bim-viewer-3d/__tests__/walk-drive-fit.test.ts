/**
 * @jest-environment node
 *
 * What stops sheet G-444's forklift, and that nothing it has stopped at holds
 * it there. Things round it are drawn blocks and sheets, and unless a test says
 * so there is no exact check, so the look around has all of it to find. How
 * deep it goes into them is measured here from what is drawn, apart from the
 * code under test.
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, elementsOfKind, executeCommand, setPartMeshProvider, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { openDrive } from "@permitzip/bim-moves";
import { showcaseDrivablePartsSheet } from "../../bim-first-party/src/seed/showcase-drivable-parts";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GameWalkController } from "../src/game-walk";
import { DEFAULT_ELEVATIONS, elementSolids, partBodySolids, type Solid } from "../src/native-geometry";
import { WalkPlay } from "../src/walk-play";
import { pieceBoxes } from "../src/walk-touch";

beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
  Object.defineProperty(globalThis, "Element", { value: class {}, configurable: true });
});
const running: (() => void)[] = [];
const stopAll = () => { for (const stop of running.splice(0)) stop(); };
afterEach(stopAll);
afterAll(() => {
  setPartMeshProvider(null);
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "Element");
});

const TRUCK = ((): PartTypeDefinition => {
  for (const c of showcaseDrivablePartsSheet()) if (c.type === "place_part" && c.mark === "TRUCK-1" && c.partType) return c.partType;
  throw new Error("G-444 should bring its forklift");
})();
/** The same truck, able to turn where it stands. */
const PIVOTS: PartTypeDefinition = { ...TRUCK, behaviors: TRUCK.behaviors?.map((b) => (b.kind === "drive" ? { ...b, turnsInPlace: true } : b)) };

type Triple = readonly [number, number, number];
const steel = () => new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
/** A block with its middle `ahead` of the truck, `up` from the floor and `right` of it, metres. Sizes go the same way. */
function block([long, high, wide]: Triple, [ahead, up, right]: Triple): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(wide, high, long), steel());
  mesh.position.set(right, up, -ahead);
  return mesh;
}
/** A level sheet with no thickness. */
function sheet([long, wide]: readonly [number, number], [ahead, up, right]: Triple): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(wide, long).rotateX(-Math.PI / 2), steel());
  mesh.position.set(right, up, -ahead);
  return mesh;
}
/** Tilted up toward what is ahead, about a point on its top face. */
function sloped([long, wide]: readonly [number, number], [ahead, up]: readonly [number, number], grade: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(wide, 0.1, long), steel());
  const tilt = Math.atan(grade);
  mesh.rotation.x = tilt;
  mesh.position.set(0, up - 0.05 * Math.cos(tilt), -ahead - 0.05 * Math.sin(tilt));
  return mesh;
}
const FLOOR = () => block([80, 0.1, 80], [0, -0.05, 0]);

function meshOf(solid: Solid): THREE.Mesh {
  if (!solid.mesh) throw new Error("the forklift should be drawn as meshes");
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(solid.mesh.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(solid.mesh.indices, 1));
  const mesh = new THREE.Mesh(geometry, steel());
  mesh.position.set(...solid.center);
  mesh.rotation.y = solid.yaw;
  mesh.userData.elementId = solid.elementId;
  return mesh;
}

type Key = "W" | "A" | "S" | "D" | "R" | "F" | "T" | "G" | "Space";
/** The forklift at the origin with someone in it, and these round it. */
function yard(things: readonly THREE.Mesh[], { floor = [FLOOR()], type = TRUCK, guarded = false }: { readonly floor?: readonly THREE.Mesh[]; readonly type?: PartTypeDefinition; /** Moves reads the truck too. */ readonly guarded?: boolean } = {}) {
  stopAll();
  let model: ModelState = { modelId: "walk-drive-fit", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: readonly Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "place_part", partId: "truck", typeId: "truck-type", partType: type, levelId: "L1", position: { x: 0, y: 0 }, mark: "TRUCK-1" },
  ];
  for (const command of commands) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const still = new THREE.Group();
  const draw = () => { still.clear(); for (const part of elementsOfKind(model.elements, "part")) for (const solid of elementSolids(part, DEFAULT_ELEVATIONS, model)) still.add(meshOf(solid)); };
  draw();
  const check = guarded ? openDrive(model, "truck") : null;
  const play = new WalkPlay({
    part: (id) => {
      const part = model.elements[asElementId(id)], of = part?.kind === "part" ? model.elements[part.typeId] : undefined;
      return part?.kind === "part" && of?.kind === "part_type" ? { part, definition: of.definition } : null;
    },
    partIds: () => ["truck"],
    partIdOf: (hit) => { const id: unknown = hit.object.userData.elementId; return typeof id === "string" ? id : null; },
    solids: (part) => partBodySolids(part, DEFAULT_ELEVATIONS, model),
    mesh: ({ solid }) => meshOf(solid),
    hide: (id) => still.children.filter((o) => o.visible && o.userData.elementId === id).map((o) => { o.visible = false; return () => { o.visible = true; }; }),
    settled: () => undefined,
    ...(guarded ? { driveCheck: () => check } : {}),
  });
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(-1.8, 1.65, 0.3);
  camera.lookAt(0, 0.9, 0.3);
  const walk = new GameWalkController();
  const world = [...floor, ...things];
  for (const mesh of world) mesh.updateMatrixWorld(true);
  walk.start(camera, null, () => [still, ...world]);
  running.push(() => { play.stop(); walk.stop(); });
  const press = (type: "keydown" | "keyup", key: Key) => window.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { code: key === "Space" ? key : `Key${key}`, key }));
  let frame = 1 / 60;
  let watch: (() => void) | null = null;
  const tick = (seconds: number, ...keys: readonly Key[]) => {
    for (const key of keys) press("keydown", key);
    for (let t = 0; t < seconds - 1e-9; t += frame) { walk.step(frame); play.step(frame, walk, camera); watch?.(); }
    for (const key of keys) press("keyup", key);
  };
  const getOn = () => { play.use(walk, camera); if (!play.driving()) throw new Error("someone should be driving"); };
  tick(0.1);
  getOn();
  tick(0.6);
  const driven = () => { const at = play["driven"].get("truck"); if (!at) throw new Error("it should be driven"); return at; };
  const pose = () => driven().state;
  const lift = () => Number(play.play.valuesOf("truck").lift ?? 0);
  return {
    play, walk, tick, getOn, driven, pose, lift,
    paced: (seconds: number) => { frame = seconds; },
    watched: (look: () => void) => { watch = look; },
    says: () => { tick(0.2); return play.current()?.text ?? null; },
    /** Hold these from a stop for so long, brake, and say how far that took it, millimetres. */
    goes: (seconds: number, ...keys: readonly Key[]) => {
      const from = pose();
      tick(seconds, ...keys);
      do tick(0.5, "Space"); while (pose().speedMmPerSec !== 0);
      const to = pose();
      return Math.hypot(to.xMm - from.xMm, to.yMm - from.yMm);
    },
    redraw: () => { draw(); walk.invalidateColliders(); play.redraw(walk); },
    /** How far what is drawn of it, over the 120 it rolls over, goes into any of these blocks, millimetres. */
    deepest: (into: readonly THREE.Mesh[] = things) => {
      const at = driven();
      const home = at.carry.clone().invert();
      let deep = 0;
      for (const mesh of play.root.children as THREE.Mesh[]) {
        // It is measured with its wheels straight, so that steering beside a wall can't wedge it there (walk-play.ts).
        if (/_wheel_/.test(String(mesh.userData.bodyId))) continue;
        mesh.updateMatrixWorld(true);
        const own = new THREE.Matrix4().multiplyMatrices(home, mesh.matrixWorld);
        for (const piece of pieceBoxes(mesh.geometry)) {
          const box = piece.clone().applyMatrix4(own);
          box.min.y = Math.max(box.min.y, 0.12);
          if (box.isEmpty()) continue;
          for (const thing of into) deep = Math.max(deep, overlap(box, at.carry, thing));
        }
      }
      return deep * 1000;
    },
  };
}

/** How far two boxes are into each other, metres: the least one would have to move to be clear. */
function overlap(box: THREE.Box3, by: THREE.Matrix4, thing: THREE.Mesh): number {
  const corners = (of: THREE.Box3, at: THREE.Matrix4) => Array.from({ length: 8 }, (_, k) => new THREE.Vector3((k & 1 ? of.max : of.min).x, (k & 2 ? of.max : of.min).y, (k & 4 ? of.max : of.min).z).applyMatrix4(at));
  const axes = (at: THREE.Matrix4) => [0, 1, 2].map((i) => new THREE.Vector3().setFromMatrixColumn(at, i).normalize());
  if (!thing.geometry.boundingBox) thing.geometry.computeBoundingBox();
  const [a, b] = [corners(box, by), corners(thing.geometry.boundingBox ?? new THREE.Box3(), thing.matrixWorld)];
  const [m, n] = [axes(by), axes(thing.matrixWorld)];
  let least = Infinity;
  for (const axis of [...m, ...n, ...m.flatMap((p) => n.map((q) => p.clone().cross(q)))]) {
    if (axis.lengthSq() < 1e-6) continue;
    axis.normalize();
    const span = (points: readonly THREE.Vector3[]) => { const on = points.map((p) => p.dot(axis)); return [Math.min(...on), Math.max(...on)] as const; };
    const [[p, q], [r, s]] = [span(a), span(b)];
    least = Math.min(least, q - r, s - p);
    if (least <= 0) return 0;
  }
  return least;
}

/** As deep as it may be in anything, millimetres: 20 from a face, and at an edge that meets something at 45 degrees 28, and a hair more for one that leans. */
const DEEP = 29.5;
const count = (n: number) => Array.from({ length: n }, (_, i) => i);

describe("what a truck has stopped at", () => {
  it.each([["the look around alone", false], ["Moves checking the truck too", true]])("lets it back away from a rail its carriage met, wherever the last frame left it, with %s", (_, guarded) => {
    for (const i of count(16)) {
      const rail = block([0.06, 0.06, 6], [9 + 0.013 * i, 0.85, 0]);
      const y = yard([rail], { guarded });
      y.tick(4, "W");
      expect(y.pose().xMm).toBeGreaterThan(7900);
      expect(y.deepest()).toBeLessThan(DEEP);
      expect(y.goes(2, "S")).toBeGreaterThan(2000);
    }
  });

  it.each([[0.06, 1.95, 1.8], [0.06, 3.9, 9], [0.01, 3.9, 9]])("lets it back away and lower its forks from a %d m pipe %d m up", (thick, up, raise) => {
    for (const i of count(16)) {
      const y = yard([block([thick, thick, 6], [9 + 0.013 * i, up, 0])]);
      y.tick(raise, "R");
      y.tick(5, "W");
      const [{ xMm: at }, lift] = [y.pose(), y.lift()];
      expect(at).toBeLessThan(9000);
      expect(y.deepest()).toBeLessThan(DEEP);
      if (i % 2) {
        y.tick(0.5, "F");
        expect(y.lift()).toBeLessThan(lift - 300);
      } else {
        // Drawing the model again mustn't let it through.
        y.redraw();
        y.tick(2, "W");
        expect(y.pose().xMm).toBeLessThan(9000);
        expect(y.deepest()).toBeLessThan(DEEP);
      }
      expect(y.goes(2, "S")).toBeGreaterThan(2000);
    }
  });

  it.each([[50, 10], [100, 10], [100, 30], [100, 60], [50, 30], [20, 10], [50, 60]])("lets it back off a floor %d mm higher under a beam that clears it by %d mm", (rise, clear) => {
    for (const guarded of [false, true]) {
      const [slab, beam] = [block([20, rise / 1000, 6], [15, rise / 2000, 0]), block([20, 0.3, 6], [13, 2.21 + clear / 1000 + 0.15, 0])];
      const y = yard([beam], { floor: [FLOOR(), slab], guarded });
      let deep = 0;
      y.watched(() => { deep = Math.max(deep, y.deepest()); });
      y.tick(4, "W");
      if (rise - clear > 20) expect(y.pose().xMm).toBeLessThan(6000);
      y.tick(1.5, "Space");
      expect(y.goes(2, "S")).toBeGreaterThan(2000);
      y.tick(2, "W", "A");
      y.tick(0.5, "Space");
      expect(y.goes(2, "S", "D")).toBeGreaterThan(1000);
      expect(deep).toBeLessThan(DEEP);
    }
  });

  it("lets it back down a ramp under a ceiling, and still stops it at the wall beyond after getting off and on", () => {
    const things = [block([30, 0.1, 6], [18, 2.55, 0]), block([0.2, 6, 6], [18, 3, 0])];
    const y = yard(things, { floor: [FLOOR(), sloped([30, 6], [5 + 15 * Math.cos(Math.atan(0.08)), 15 * Math.sin(Math.atan(0.08))], 0.08)] });
    y.tick(6, "W");
    const stopped = y.pose().xMm;
    expect(stopped).toBeGreaterThan(5000);
    expect(stopped).toBeLessThan(9500);
    y.redraw();
    y.tick(4, "W");
    expect(y.pose().xMm).toBeLessThan(9500);
    expect(y.deepest()).toBeLessThan(DEEP);
    expect(y.goes(2, "S")).toBeGreaterThan(2000);
  });
});

describe("a kerb by a step or on a ramp", () => {
  /** A slab this much higher from 6 m ahead. */
  const step = (up: number) => [FLOOR(), block([14, up, 12], [13, up / 2, 0])];

  it.each([[0.3, "on its own"], [0.45, "on its own"], [0.6, "with Moves"], [0.8, "with Moves"], [1, "on its own"], [1, "with Moves"]])("never holds a truck that climbs a step to a wheel stop %d m past its edge, %s", (past, how) => {
    const stop = block([0.1, 0.14, 1.8], [6 + past, 0.11 + 0.07, 0]);
    for (const keys of [["S"], ["S", "A"]] as const) {
      const y = yard([stop], { floor: step(0.11), guarded: how === "with Moves" });
      let deep = 0;
      y.watched(() => { deep = Math.max(deep, y.deepest()); });
      y.tick(4, "W");
      y.tick(1, "Space");
      expect(y.pose().xMm).toBeLessThan(6000 + past * 1000);
      expect(y.goes(2, ...keys)).toBeGreaterThan(2000);
      expect(deep).toBeLessThan(DEEP);
    }
  });

  it.each([[0.03, 0.14], [0.03, 0.25], [0.09, 0.14], [0.11, 0.125], [0.11, 0.16], [0.11, 0.18]])("stops it with a step %d m up and a kerb %d m high, wherever the kerb is, and lets it back away", (up, high) => {
    for (const i of count(12)) {
      const past = 0.2 + 0.2 * i;
      const y = yard([block([0.1, high, 6], [6 + past, up + high / 2, 0])], { floor: step(up) });
      let deep = 0;
      y.watched(() => { deep = Math.max(deep, y.deepest()); });
      y.tick(4, "W");
      y.tick(1, "Space");
      const far = y.pose().xMm < 6000 + past * 1000 ? y.goes(2, "S") : 0;
      expect([past, far > 2000, deep < DEEP]).toEqual([past, true, true]);
    }
  });

  it.each([0.08, 0.12, 0.2])("stops the forks of a truck going up a grade of %d at one over 120 high, and lets it roll over a lower one", (grade) => {
    const kerb = (high: number) => { const mesh = block([0.1, high, 6], [12, 12 * grade + high / 2, 0]); mesh.rotation.x = Math.atan(grade); return mesh; };
    for (const high of [0.09, 0.13, 0.15, 0.18]) {
      const y = yard([kerb(high)], { floor: [sloped([80, 80], [0, 0], grade)] });
      let deep = 0, was = 0, slowed = false;
      y.watched(() => { const now = y.pose().speedMmPerSec; deep = Math.max(deep, y.deepest()); slowed ||= now < was; was = now; });
      y.tick(4, "W");
      expect(deep).toBeLessThan(DEEP);
      if (high < 0.12) expect([y.pose().xMm > 15_000, slowed]).toEqual([true, false]);
      else expect(y.pose().xMm).toBeLessThan(11_950 - 1850);
    }
  });

  it.each([0.13, 0.19, 0.2, 0.21, 0.3])("stops lowered forks at one %d m high, though its face is drawn as two triangles", (high) => {
    for (const i of count(8)) {
      const face = 11.95 + 0.013 * i;
      const y = yard([block([0.1, high, 6], [face + 0.05, high / 2, 0.2 * i])]);
      y.tick(4, "W");
      // The tips are 2,000 ahead of its middle.
      expect(face * 1000 - y.pose().xMm).toBeGreaterThan(2000 - 21);
    }
  });
});

describe("forks on their way down", () => {
  it.each([[0, 60], [0, 30], [0.003, 60], [0.003, 30], [0.006, 30], [0.012, 30], [0.03, 60]])("stop on a shelf %d m thick at %d frames a second, and go up again", (thick, fps) => {
    for (const i of count(12)) {
      const up = 1 + 0.0037 * i, middle = [2.1 + 1.4 + 1.5, up, 0] as const;
      const shelf = thick === 0 ? sheet([3, 2], middle) : block([3, thick, 2], middle);
      const y = yard([shelf], { guarded: i % 2 === 1 });
      y.paced(1 / fps);
      y.tick(1.8, "R");
      const top = y.lift();
      y.tick(1, "W");
      y.tick(1, "Space");
      expect(y.pose().xMm).toBeGreaterThan(1900);
      y.tick(4, "F");
      // Their underside is 50 up when they are down, and one frame lowers them 700 a second.
      const above = y.lift() + 50 - (up + thick / 2) * 1000;
      expect(above).toBeGreaterThan(-1);
      expect(above).toBeLessThan(700 / fps + 1);
      if (i % 2) expect(y.says()).toBe("Get off · Stopped on something");
      y.tick(4, "R");
      expect(y.lift()).toBeGreaterThan(top);
      expect(y.goes(2, "S")).toBeGreaterThan(1500);
    }
  });
});

describe("a truck that leans on a slope", () => {
  it.each([-0.12, -0.06, 0, 0.06, 0.12])("meets a pipe where its raised carriage is drawn, at a grade of %d", (grade) => {
    const pipe = block([0.06, 0.06, 8], [12, 12 * grade + 3.5, 0]);
    const y = yard([pipe], { floor: [sloped([80, 80], [0, 0], grade)] });
    y.tick(3000 / 700, "R");
    let deep = 0;
    y.watched(() => { deep = Math.max(deep, y.deepest()); });
    y.tick(6, "W");
    expect(deep).toBeLessThan(DEEP);
    const at = new THREE.Vector3(0, 12 * grade + 3.5, -12).applyMatrix4(y.driven().carry.clone().invert());
    // The carriage's front is 930 ahead of its middle, and one frame takes it 50.
    expect(-at.z - 0.03).toBeGreaterThan(0.93 - 0.021);
    expect(-at.z - 0.03).toBeLessThan(0.93 + 0.08);
    expect(y.goes(2, "S")).toBeGreaterThan(1500);
  });
});

describe("a truck that is in something already", () => {
  const duct = () => block([20, 0.3, 0.3], [5, 2.21 - 0.038 + 0.15, 0]);
  const wall = () => block([0.2, 3, 6], [8, 1.5, 0]);

  it("slides along it, and still stops at the wall", () => {
    const y = yard([duct(), wall()]);
    y.tick(4, "W");
    expect(y.pose().xMm).toBeGreaterThan(5500);
    expect(y.deepest([wall()].map((mesh) => { mesh.updateMatrixWorld(true); return mesh; }))).toBeLessThan(DEEP);
    expect(y.goes(2, "S")).toBeGreaterThan(2000);
  });

  it("goes no further up into it, and can come down from it", () => {
    const y = yard([duct()]);
    const deep = y.deepest();
    y.tick(1, "R");
    expect(y.deepest()).toBeLessThan(deep + 1);
  });

  it("drives out of a post, a wall or another truck that someone puts in it, without getting off", () => {
    const puts: readonly (readonly [Triple, Triple])[] = [
      [[0.05, 2, 0.05], [0.5, 1, 0]], [[0.05, 2, 0.05], [-0.4, 1, 0.3]], [[0.2, 3, 6], [0.1, 1.5, 0]], [[0.2, 3, 6], [-0.6, 1.5, 0]], [[2, 2, 1], [1, 1, 0.4]], [[2, 2, 1], [-0.9, 1, -0.2]], [[8, 0.2, 0.2], [0, 0.6, 0.3]],
    ];
    for (const [size, [ahead, up, right]] of puts) {
      const y = yard([]);
      y.tick(0.5, "W");
      y.tick(0.5, "Space");
      const thing = block(size, [ahead + y.pose().xMm / 1000, up, right]);
      thing.updateMatrixWorld(true);
      y.walk.setMovers([thing]);
      const far = Math.max(...(["S", "W"] as const).map((key) => y.goes(2.5, key)));
      expect([ahead, up, right, far > 1500 ? "" : far]).toEqual([ahead, up, right, ""]);
      expect(far).toBeGreaterThan(1500);
    }
  });

  it("gets out from between two rails it was placed in", () => {
    const y = yard([block([0.06, 0.06, 4], [0.93 - 0.02, 0.85, 0]), block([0.06, 0.06, 4], [-0.93, 0.6, 0]), wall()]);
    expect(Math.max(y.goes(3, "W"), y.goes(3, "S"))).toBeGreaterThan(1500);
    y.tick(5, "W");
    expect(y.pose().xMm).toBeLessThan(7000);
  });
});

it("doesn't swing its forks past a thin post on a slow frame, turning where it stands", () => {
  for (const thick of [0.005, 0.01, 0.02]) for (const i of count(14)) {
    const at = THREE.MathUtils.degToRad(40 + 0.7 * i);
    const y = yard([block([thick, 3, thick], [1.9 * Math.cos(at), 1.5, -1.9 * Math.sin(at)])], { type: PIVOTS });
    y.tick(1.2, "R");
    y.paced(0.04);
    y.tick(1.2, "A");
    expect(y.pose().headingDeg).toBeGreaterThan(5);
    expect(y.pose().headingDeg).toBeLessThan(60);
    y.tick(1, "D");
    expect(y.pose().headingDeg).toBeLessThan(0);
  }
});

it("leaves a drawing with rays of its own to those rays", () => {
  const panel = Object.assign(block([0.02, 1, 1], [8, 0.5, 0]), { raycast: () => undefined });
  const y = yard([panel]);
  y.tick(4, "W");
  expect(y.pose().xMm).toBeGreaterThan(12_000);
});

/** The same numbers for the same seed (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Floors, ramps and steps, with rails, pipes, ceilings, shelves and posts all round. */
function scene(any: () => number): { readonly floor: THREE.Mesh[]; readonly things: THREE.Mesh[] } {
  const from = (low: number, high: number) => low + (high - low) * any();
  const kind = Math.floor(any() * 4), grade = from(0.03, 0.12) * (any() < 0.5 ? -1 : 1);
  const floor = kind === 0 ? [sloped([80, 80], [0, 0], grade)] : [FLOOR()];
  if (kind === 1) { const up = from(0.03, 0.11); floor.push(block([12, up, 30], [from(3, 5) + 6, up / 2, 0])); }
  const start = from(2.5, 5), rise = Math.abs(grade), long = 14;
  if (kind === 2) floor.push(sloped([long, 30], [start + long / 2 * Math.cos(Math.atan(rise)), long / 2 * Math.sin(Math.atan(rise))], rise));
  const floorAt = (ahead: number) => (kind === 0 ? grade * ahead : kind === 2 ? Math.min(Math.max(0, ahead - start), long) * rise : 0);
  const things: THREE.Mesh[] = [];
  const turned = (mesh: THREE.Mesh) => { mesh.rotation.y = any() < 0.4 ? from(-0.8, 0.8) : 0; return mesh; };
  for (let i = 0; i < 9; i++) {
    const ahead = (any() < 0.75 ? 1 : -1) * from(2.8, 11), right = from(-3, 3), z = floorAt(ahead);
    const thin = [0.004, 0.02, 0.06, 0.1][Math.floor(any() * 4)] ?? 0.06;
    const what = Math.floor(any() * 6);
    if (what === 0) things.push(turned(block([thin, thin, from(1, 6)], [ahead, z + from(0.45, 1.2), right])));
    else if (what === 1) things.push(turned(block([thin, thin, from(3, 8)], [ahead, z + from(2, 4.2), right])));
    else if (what === 2) things.push(turned(block([from(1, 6), 0.1, from(1, 6)], [ahead, z + from(2.2, 2.6) + 0.05, right])));
    else if (what === 3) things.push(turned(block([from(0.6, 2), thin, from(1, 3)], [ahead, z + from(0.45, 1.6), right])));
    else if (what === 4) things.push(turned(block([thin, 4, thin], [ahead, z + 2, right])));
    else things.push(turned(block([0.2, 3, from(1, 4)], [ahead, z + 1.5, right])));
  }
  return { floor, things };
}

/** Kerbs, wheel stops and low walls on a step, on a ramp and past its top. */
function kerbs(any: () => number): { readonly floor: THREE.Mesh[]; readonly things: THREE.Mesh[] } {
  const from = (low: number, high: number) => low + (high - low) * any();
  const start = from(2.5, 5), step = any() < 0.5, grade = from(0.05, 0.2), long = from(3, 8), up = from(0.03, 0.115);
  const lean = Math.atan(grade), along = long * Math.cos(lean), top = step ? up : long * Math.sin(lean);
  const floor = step ? [FLOOR(), block([14, up, 30], [start + 7, up / 2, 0])]
    : [FLOOR(), sloped([long, 30], [start + along / 2, top / 2], grade), block([14, top, 30], [start + along + 7, top / 2, 0])];
  const things = Array.from({ length: 5 }, () => {
    const past = from(0.2, 6), high = [0.1, 0.125, 0.14, 0.16, 0.2, 0.3, 1][Math.floor(any() * 7)] ?? 0.14, sits = step ? up : Math.min(top, past * grade);
    const kerb = block([[0.02, 0.1, 0.3][Math.floor(any() * 3)] ?? 0.1, high, from(0.5, 6)], [start + past, sits + high / 2, from(-2, 2)]);
    if (!step && past < along) kerb.rotation.x = lean;
    else if (any() < 0.3) kerb.rotation.y = from(-0.8, 0.8);
    return kerb;
  });
  return { floor, things };
}

const DRIVES: readonly (readonly Key[])[] = [["W"], ["S"], ["W", "A"], ["W", "D"], ["S", "A"], ["S", "D"]];

/** Drive about at random. Everything that goes wrong, in words. */
function wander(seed: number, around = scene, legs = 14): string[] {
  const any = seeded(seed), wrong: string[] = [];
  const { floor, things } = around(any);
  const y = yard(things, { floor });
  // Where nothing would move it at all, it gets 4 mm of play. Placed in something, it may go through that to get out.
  const allowed = y.deepest() > 1 ? Infinity : DEEP + 4;
  let deep = 0;
  y.watched(() => { deep = Math.max(deep, y.deepest()); });
  const back: Record<string, Key> = { W: "S", S: "W" };
  for (let leg = 0; leg < legs; leg++) {
    y.paced([1 / 60, 1 / 60, 1 / 30, 0.05][Math.floor(any() * 4)] ?? 1 / 60);
    const say = (what: string) => wrong.push(`seed ${seed} leg ${leg}: ${what} at ${JSON.stringify(y.pose())}, lift ${y.lift()}`);
    const keys = DRIVES[Math.floor(any() * DRIVES.length)] ?? ["W"];
    const came = y.goes(0.3 + 2.2 * any(), ...keys);
    if (deep > allowed) { say(`${deep.toFixed(1)} mm in`); deep = 0; }
    const fork: Key = (["R", "R", "F", "T", "G"] as const)[Math.floor(any() * 5)] ?? "R";
    const [was, seconds] = [y.lift(), 0.2 + 2 * any()];
    y.tick(seconds, fork);
    if (deep > allowed) { say(`${fork}: ${deep.toFixed(1)} mm in`); deep = 0; }
    if (fork === "R" && y.lift() - was > 60 && any() < 0.5) {
      const up = y.lift();
      y.tick((up - was) / 700 + 0.1, "F");
      // Straight back down the way they came, unless they come to rest on what they stood a little way in before.
      if (y.lift() > was + 45) say(`F from ${up} only went down to ${y.lift()}, from ${was}`);
    } else if (came > 200 && fork !== "T" && fork !== "G" && y.lift() === was) {
      const [first = "W", ...rest] = keys;
      // It may have turned against something on the way in, or slid along it, so it may first take turning back, or other steering.
      const { xMm, yMm } = y.pose();
      let gone = 0;
      const out = back[first] ?? "S", unturn = rest.map((key): Key => (key === "A" ? "D" : "A"));
      for (const tried of [[out, ...rest], [first, ...unturn], [out, ...rest], [out], [out, "A"], [out, "D"]] as const) if (gone < Math.min(came, 400) / 2) {
        y.goes(1, ...tried);
        gone = Math.max(gone, Math.hypot(y.pose().xMm - xMm, y.pose().yMm - yMm));
      }
      if (gone < Math.min(came, 400) / 2) say(`came ${came.toFixed(0)} with ${keys.join("+")} and went back ${gone.toFixed(0)}`);
    }
    if (deep > allowed) { say(`going back: ${deep.toFixed(1)} mm in`); deep = 0; }
  }
  // Wherever it ended, some key still moves it.
  let most = 0;
  const drives = () => { for (const keys of DRIVES) if (most <= 100) most = Math.max(most, y.goes(0.8, ...keys)); };
  drives();
  // In a tight spot it may take some shunting, as it would to park.
  const { xMm, yMm } = y.pose();
  const shunts: readonly (readonly (readonly Key[])[])[] = [[["W", "A"], ["S", "D"]], [["W", "D"], ["S", "A"]]];
  for (const pair of shunts) for (let turn = 0; turn < 24 && most <= 100; turn++) {
    y.goes(0.5, ...(pair[turn % 2] ?? []));
    most = Math.max(most, Math.hypot(y.pose().xMm - xMm, y.pose().yMm - yMm));
  }
  // Tilting the mast can pinch a post between it and the body. Tilting it back lets go.
  for (const fork of ["T", "G", "F", "R"] as const) if (most <= 100) { y.tick(2, fork); drives(); }
  if (most <= 100) wrong.push(`seed ${seed}: nothing moves it more than ${most.toFixed(0)}`);
  return wrong;
}

describe("a driver who does anything at all", () => {
  // Each of the long ones once held the truck for good, or let it in too deep.
  it.each([[1, 2, 3], [53, 145, 206], [212, 240, 276], [352, 2005, 2254], [3070, 38, 52]])("is never held for good, or let into anything, with seeds %d, %d and %d", (...seeds) => {
    expect(seeds.flatMap((seed) => wander(seed))).toEqual([]);
  });

  // The first held the truck before, and the second let a kerb in too deep.
  it.each([[11, 144, 1], [2, 3, 4], [5, 6, 7]])("nor by kerbs on steps and ramps, with seeds %d, %d and %d", (...seeds) => {
    expect(seeds.flatMap((seed) => wander(seed, kerbs))).toEqual([]);
  });
});

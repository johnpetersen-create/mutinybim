/**
 * @jest-environment node
 *
 * Driving a part while walking: getting on, steering it with collisions,
 * working its joints, getting off beside it, and everything back at the end.
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, elementsOfKind, executeCommand, partDefinition, partTypeIssues, setPartMeshProvider, withUpgradePolicy, type ModelState, type PartDrive, type PartTypeDefinition, type Usable } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { presenceSchema, type WalkState } from "@permitzip/bim-sync";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GameWalkController } from "../src/game-walk";
import { DEFAULT_ELEVATIONS, elementSolids, partBodySolids, type Solid } from "../src/native-geometry";
import type { WalkRider } from "../src/walk-mover-point";
import { WalkPlay } from "../src/walk-play";
import { WalkTogether, type WalkPose } from "../src/walk-together";

beforeAll(async () => {
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  // Just enough of a page for its keys. The part kernel loads its shapes in Node.
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
  Object.defineProperty(globalThis, "Element", { value: class {}, configurable: true });
});
afterAll(() => {
  setPartMeshProvider(null);
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "Element");
});

const running: (() => void)[] = [];
const stopAll = () => { for (const stop of running.splice(0)) stop(); };
afterEach(stopAll);

const HOW: PartDrive = {
  name: "Truck", seat: { x: 0, y: -200, z: 800 }, topSpeedMmPerSec: 4000, accelerationMmPerSec2: 4000, turnDegPerSec: 90,
  controls: [{ name: "Forks", param: "lift", perSecond: 1000 }],
};

/** A 1 m by 2 m body with a 1 m plate out in front of it that lifts 1.5 m. Forward is its y. */
function truck(drive: PartDrive = HOW): PartTypeDefinition {
  const box = (id: string, [x0, y0, x1, y1]: readonly [number, number, number, number], start: number, end: number) => ({
    sketch: { id, name: id, plane: "base", points: [{ id: `${id}_a`, u: x0, v: y0 }, { id: `${id}_b`, u: x1, v: y0 }, { id: `${id}_c`, u: x1, v: y1 }, { id: `${id}_d`, u: x0, v: y1 }],
      entities: [{ kind: "rectangle" as const, id: `${id}_e`, corners: [`${id}_a`, `${id}_b`, `${id}_c`, `${id}_d`] as [string, string, string, string] }],
      constraints: [{ kind: "fix" as const, point: `${id}_a`, u: x0, v: y0 }, { kind: "fix" as const, point: `${id}_c`, u: x1, v: y1 }] },
    profile: { id: `${id}_p`, name: id, sketch: id, outer: { edges: [`${id}_e`] } },
    feature: { kind: "extrude" as const, id: `${id}_s`, name: id, operation: "join" as const, profile: `${id}_p`, start, end },
  });
  const all = [box("body", [-500, -1000, 500, 1000], 100, 1000), box("plate", [-400, 1000, 400, 2000], 150, 250)];
  return partDefinition("Test", {
    typeName: "Truck", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"],
    instanceParams: [{ name: "lift", label: "Lift", kind: "length", unit: "mm", min: 0, max: 1500, default: 0 }],
    source: { kind: "builtin", libraryVersion: "test" }, behaviors: [{ kind: "drive", ...drive }],
    model: {
      schema: 3, id: "truck", referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [],
      sketches: all.map((p) => p.sketch), profiles: all.map((p) => p.profile), features: all.map((p) => p.feature),
      bodies: [{ id: "forks", name: "Forks", features: ["plate_s"] }],
      joints: [{ kind: "prismatic", id: "mast", name: "Mast", parent: "ground", child: "forks", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "lift" } }],
    },
  });
}

function meshOf(solid: Solid): THREE.Mesh {
  if (!solid.mesh) throw new Error("the part should be drawn as a mesh");
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(solid.mesh.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(solid.mesh.indices, 1));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.position.set(...solid.center);
  mesh.rotation.y = solid.yaw;
  mesh.userData.elementId = solid.elementId;
  return mesh;
}

function block(size: readonly [number, number, number], at: readonly [number, number, number]): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.position.set(...at);
  return mesh;
}

type Key = "W" | "A" | "S" | "D" | "R" | "F" | "Space";

/** The truck at the origin, its front toward -z, and a person at its left side facing it. */
function yard(obstacles: readonly THREE.Mesh[] = [], place: { readonly drive?: PartDrive; readonly mount?: "on_side"; readonly floor?: readonly [number, number]; /** This many more of them, far away. */ readonly parked?: number; readonly people?: readonly THREE.Vector3[]; readonly uses?: readonly Usable[]; /** What other parts draw that goes along with it. */ readonly riders?: () => WalkRider[] } = {}) {
  // One walk has the keys at a time.
  stopAll();
  let model: ModelState = { modelId: "walk-drive", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const definition = truck(place.drive);
  for (const command of [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as const,
    { type: "place_part", partId: "truck", typeId: "truck-type", partType: definition, levelId: "L1", position: { x: 0, y: 0 }, mark: "T-1", ...(place.mount ? { mount: place.mount } : {}) } as const,
    ...Array.from({ length: place.parked ?? 0 }, (_, i) => ({ type: "place_part", partId: `parked-${i}`, typeId: "truck-type", levelId: "L1", position: { x: 100_000 + 4000 * i, y: 0 }, mark: `P-${i}` }) as const),
  ]) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const still = new THREE.Group();
  const [far, middle] = place.floor ?? [80, 0];
  const world = [block([80, 0.1, far], [0, -0.05, middle]), ...obstacles];
  const draw = () => { for (const part of elementsOfKind(model.elements, "part")) for (const solid of elementSolids(part, DEFAULT_ELEVATIONS, model)) still.add(meshOf(solid)); };
  draw();
  const settled = jest.fn();
  let reads = 0;
  const play = new WalkPlay({
    part: (id) => {
      reads++;
      const part = model.elements[asElementId(id)];
      const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
      return part?.kind === "part" && type?.kind === "part_type" ? { part, definition: type.definition } : null;
    },
    partIds: () => elementsOfKind(model.elements, "part").map((part) => part.id),
    partIdOf: (hit) => { const id: unknown = hit.object.userData.elementId; return typeof id === "string" ? id : null; },
    solids: (part) => partBodySolids(part, DEFAULT_ELEVATIONS, model),
    mesh: ({ solid }) => meshOf(solid),
    hide: (id) => still.children.filter((o) => o.visible && o.userData.elementId === id).map((o) => { o.visible = false; return () => { o.visible = true; }; }),
    people: () => place.people ?? [],
    ...(place.uses ? { usesOf: (id: string) => (id === "truck" ? place.uses ?? [] : []) } : {}),
    settled,
    ...(place.riders ? { riders: (id) => (id === "truck" ? place.riders?.() ?? [] : []) } : {}),
  });
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(-1.8, 1.65, 0.3);
  camera.lookAt(0, 0.7, 0.3);
  const walk = new GameWalkController();
  walk.start(camera, null, () => [still, ...world]);
  running.push(() => { play.stop(); walk.stop(); });
  const press = (type: "keydown" | "keyup", key: Key) => {
    window.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { code: key === "Space" ? key : `Key${key}`, key }));
  };
  const tick = (seconds: number, ...keys: Key[]) => {
    for (const key of keys) press("keydown", key);
    for (let t = 0; t < seconds - 1e-9; t += 0.02) { walk.step(0.02); play.step(0.02, walk, camera); }
    for (const key of keys) press("keyup", key);
  };
  const where = () => {
    const box = new THREE.Box3();
    for (const mesh of play.root.children) box.expandByObject(mesh, true);
    return box;
  };
  tick(0.1);
  return { play, walk, camera, still, settled, reads: () => reads, tick, where, use: () => play.use(walk, camera), model: () => model, redraw: () => { still.clear(); draw(); walk.invalidateColliders(); play.redraw(walk); },
    remove: () => { model = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "truck")) }; } };
}

describe("driving a part while walking", () => {
  it("drives off with a sign on its mast and a box fixed to its body, before the forks have moved", () => {
    const names = ["sign", "box"] as const;
    // Over the plate, 1.6 m ahead of its middle, and over the body, 1.2 m up.
    const riders = (): WalkRider[] => [
      { mesh: Object.assign(block([0.4, 0.3, 0.02], [0, 0.4, -1.6]), { name: "sign" }), putOn: true, ride: { piece: "forks" } },
      { mesh: Object.assign(block([0.2, 0.2, 0.2], [0, 1.2, 0.5]), { name: "box" }), putOn: true, ride: null },
    ];
    const { play, tick, use, redraw } = yard([], { riders });
    const at = () => {
      play.root.updateMatrixWorld(true);
      return names.map((name) => play.root.children.find((o) => o.name === name)?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3(NaN));
    };
    use();
    const [sign, box] = at();
    tick(1, "W");
    const went = at().map((now, i) => now.z - ((i === 0 ? sign : box)?.z ?? 0));
    expect(went[0]).toBeLessThan(-1);
    expect(went[1]).toBeCloseTo(went[0] ?? 0);
    tick(1);
    const parked = at();
    redraw();
    for (const [i, now] of at().entries()) expect(now.distanceTo(parked[i] ?? now)).toBeLessThan(1e-3);
    // The forks lift the sign from where the truck is, and not the box.
    tick(0.5, "R");
    const [lifted, still] = at();
    expect((lifted?.y ?? 0) - (parked[0]?.y ?? 0)).toBeGreaterThan(0.4);
    expect(still?.y).toBeCloseTo(parked[1]?.y ?? 0);
  });

  it("runs into things with what it carries, from the first move", () => {
    // A board on the forks that sticks out 1 m past the plate, and a wall across the way.
    const riders = (): WalkRider[] => [{ mesh: block([0.8, 0.3, 1], [0, 0.4, -2.5]), putOn: true, ride: { piece: "forks" } }];
    const stops = (extra: Parameters<typeof yard>[1]) => {
      const { play, camera, tick, use } = yard([block([4, 2, 0.2], [0, 1, -5.1])], extra);
      use();
      tick(3, "W");
      expect(play.driving()).toBe("Truck");
      return camera.position.z;
    };
    expect(stops({ riders }) - stops({})).toBeCloseTo(1, 0);
  });

  it("is a part type the model accepts", () => expect(partTypeIssues(truck())).toEqual([]));

  it("gets on, drives off with the person in the seat, and leaves the model alone", () => {
    const { play, camera, still, tick, where, use, model } = yard();
    const before = JSON.stringify(model());
    expect(play.current()).toMatchObject({ partId: "truck", name: "Truck", action: "Drive" });
    expect(use()).toMatchObject({ local: true });
    expect(play.driving()).toBe("Truck");
    tick(0.6);
    expect(play.current()).toMatchObject({ name: "Truck · R / F Forks · Space Brake", action: "Get off" });
    expect(still.children.some((o) => o.visible)).toBe(false);
    // The seat is 200 mm behind its middle, and eyes are 780 mm above it.
    expect(camera.position.x).toBeCloseTo(0);
    expect(camera.position.y).toBeCloseTo(1.58);
    expect(camera.position.z).toBeCloseTo(0.2);
    expect(camera.getWorldDirection(new THREE.Vector3()).z).toBeCloseTo(-1);
    const start = where();
    tick(2, "W");
    const gone = where().min.z - start.min.z;
    expect(gone).toBeLessThan(-5);
    expect(camera.position.z - 0.2).toBeCloseTo(gone, 3);
    expect(where().min.y).toBeCloseTo(0.1);
    expect(JSON.stringify(model())).toBe(before);
  });

  it("gives the driver's hands what they hold, which goes with the part until they get off", () => {
    const side = (x: number) => ({ kind: "bar", at: [x, 300, 1100] as [number, number, number], out: [0, 0, 1] as [number, number, number], along: [0, 1, 0] as [number, number, number], thicknessMm: 28 });
    const { play, camera, tick, use, redraw } = yard([], { drive: { ...HOW, grips: { left: side(-150), right: side(150) } } });
    expect(play.holding()).toBeNull();
    use();
    tick(0.6);
    const held = play.holding();
    /** Where a hand's hold is, seen by the driver. */
    const seen = (hand: 0 | 1) => {
      const hold = held?.[hand];
      if (!hold) throw new Error("each hand has something to hold");
      hold.frame.updateWorldMatrix(true, false);
      camera.updateMatrixWorld();
      return hold.grip.at.clone().applyMatrix4(hold.frame.matrixWorld).applyMatrix4(camera.matrixWorldInverse).toArray();
    };
    const [left, right] = [seen(0), seen(1)];
    expect(left[0]).toBeCloseTo(-0.15);
    expect(right[0]).toBeCloseTo(0.15);
    // 1.1 m off the floor and half a metre ahead of the seat, from eyes at 1.58 m.
    expect(Math.hypot(right[1] ?? NaN, right[2] ?? NaN)).toBeCloseTo(Math.hypot(0.48, 0.5));
    tick(2, "W", "A");
    const inPlace = () => {
      // The very same thing to hold, or the hands would let go of it and take it again.
      expect(play.holding()).toBe(held);
      for (const [i, at] of [left, right].entries()) for (const [axis, value] of seen(i ? 1 : 0).entries()) expect(value).toBeCloseTo(at[axis] ?? NaN, 2);
    };
    inPlace();
    // Someone edits the model on the way.
    redraw();
    inPlace();
    tick(1, "W");
    inPlace();
    use();
    expect(play.holding()).toBeNull();
  });

  it("puts a hand where the walker points on a part that was driven away", () => {
    const forks: Usable = { id: "forks", name: "Forks", trigger: "use", body: "forks", seconds: 1, states: [{ name: "Down", values: { lift: 0 } }, { name: "Up", values: { lift: 1000 } }] };
    const { play, walk, camera, tick, use, where } = yard([], { uses: [forks] });
    /** How far along the forks from where they point the hand goes, from beside forks that are `away` from where they were placed. */
    const off = (away: number) => {
      const pointed = new THREE.Vector3(-0.35, 0.25, -1.5 + away);
      camera.position.set(-1.2, 1.65, pointed.z);
      camera.lookAt(pointed);
      camera.updateMatrixWorld();
      const hold = play.use(walk, camera)?.hold;
      if (!hold) throw new Error("the forks can be used");
      hold.frame.updateWorldMatrix(true, false);
      return hold.grip.at.clone().applyMatrix4(hold.frame.matrixWorld).z - pointed.z;
    };
    use();
    const start = where().min.z;
    tick(2, "W");
    tick(3, "Space");
    use();
    tick(1);
    expect(play.driving()).toBeNull();
    const away = where().min.z - start;
    expect(away).toBeLessThan(-4);
    expect(off(away)).toBeCloseTo(0, 2);
  });

  it("steers left with A, and the view turns with it", () => {
    const { camera, tick, use, where } = yard();
    use();
    tick(1.2, "W", "A");
    const ahead = camera.getWorldDirection(new THREE.Vector3());
    expect(ahead.x).toBeLessThan(-0.5);
    expect(where().getCenter(new THREE.Vector3()).x).toBeLessThan(-0.5);
  });

  it("stops at a wall, a post thinner than one frame's travel, and a wall behind", () => {
    for (const [obstacle, key, end, at] of [
      [block([10, 3, 0.2], [0, 1.5, -8]), "W", "min", -7.9],
      [block([0.05, 3, 0.05], [0.2, 1.5, -8]), "W", "min", -7.975],
      [block([10, 3, 0.2], [0, 1.5, 6]), "S", "max", 5.9],
    ] as const) {
      const { tick, use, where } = yard([obstacle]);
      use();
      tick(6, key);
      const stopped = where()[end].z;
      expect(Math.abs(stopped)).toBeLessThanOrEqual(Math.abs(at) + 0.025);
      expect(Math.abs(stopped)).toBeGreaterThan(Math.abs(at) - 0.25);
    }
  });

  it("climbs a ramp, and won't drive off an edge or up a kerb", () => {
    const ramp = block([6, 0.1, 10], [0, 0, 0]);
    ramp.rotation.x = 0.1;
    ramp.position.set(0, 0.5 - 0.05, -7.5);
    const up = yard([ramp]);
    up.use();
    up.tick(2.6, "W");
    expect(up.camera.position.y).toBeGreaterThan(1.75);
    for (const [obstacles, place] of [[[], { floor: [14, 2] }], [[block([10, 0.4, 5], [0, 0.2, -8])], {}]] as const) {
      const over = yard(obstacles, place);
      over.use();
      over.tick(6, "W");
      expect(over.camera.position.y).toBeCloseTo(1.58, 1);
      expect(over.where().min.z).toBeGreaterThan(-8);
    }
  });

  it("raises the forks while R is held, and stops them under something", () => {
    const { tick, use, where, model } = yard();
    use();
    tick(0.5, "R");
    expect(where().max.y).toBeCloseTo(1);
    tick(0.7, "R");
    expect(where().max.y).toBeGreaterThan(1.35);
    tick(3, "R");
    expect(where().max.y).toBeCloseTo(1.75);
    tick(3, "F");
    expect(where().max.y).toBeCloseTo(1);
    const part = model().elements[asElementId("truck")];
    expect(part?.kind === "part" ? part.values : null).not.toHaveProperty("lift");

    const under = yard([block([4, 0.1, 1.5], [0, 1.3, -2.2])]);
    under.use();
    under.tick(3, "R");
    expect(under.where().max.y).toBeLessThan(1.3);
    expect(under.where().max.y).toBeGreaterThan(1.1);
  });

  it("leaves the forks alone while someone at the wheel types", () => {
    const { tick, use, where } = yard();
    use();
    const field = Object.assign(Object.create(Element.prototype), { closest: () => field });
    const event = Object.assign(new Event("keydown", { cancelable: true }), { code: "KeyR", key: "r" });
    Object.defineProperty(event, "target", { value: field });
    window.dispatchEvent(event);
    tick(1);
    expect(where().max.y).toBeCloseTo(1);
  });

  it("gets off beside it on the clear side, where a person then walks, and it stays there", () => {
    const { play, walk, camera, tick, use, where } = yard([block([0.2, 3, 60], [-0.9, 1.5, -30])]);
    use();
    tick(2, "W");
    expect(use()).toMatchObject({ state: 0, local: true });
    expect(play.driving()).toBeNull();
    const left = where();
    expect(camera.position.x).toBeGreaterThan(left.max.x + 0.2);
    expect(camera.position.y).toBeCloseTo(1.65);
    tick(0.5);
    expect(camera.position.y).toBeCloseTo(1.65);
    // It is solid where it was left: a ray across its body meets it.
    const { x, z } = left.getCenter(new THREE.Vector3());
    const meets = new THREE.Raycaster(new THREE.Vector3(x + 3, 0.6, z + 0.5), new THREE.Vector3(-1, 0, 0), 0, 3);
    expect(meets.intersectObjects(walk.collidersNear(x, z, 4), false).length).toBeGreaterThan(0);
    play.stop();
  });

  it("won't let a person off with no room anywhere, or turn them out of the seat", () => {
    const { play, walk, tick, use } = yard();
    use();
    tick(0.5);
    jest.spyOn(walk, "collidersNear").mockReturnValue([]);
    expect(use()).toBeNull();
    expect(play.driving()).toBe("Truck");
  });

  it("puts it back when the walk ends", () => {
    const { play, tick, use, still } = yard();
    use();
    tick(2, "W");
    play.stop();
    expect(play.root.children).toHaveLength(0);
    expect(still.children.every((o) => o.visible)).toBe(true);
    expect(play.driving()).toBeNull();
  });

  it("keeps its place when the model is drawn again, and sets the person down if it is deleted", () => {
    const { play, walk, camera, tick, use, where, redraw, remove } = yard();
    use();
    tick(2, "W");
    tick(3, "Space");
    const at = where().min.z;
    redraw();
    expect(where().min.z).toBeCloseTo(at);
    expect(play.driving()).toBe("Truck");
    remove();
    redraw();
    expect(play.driving()).toBeNull();
    tick(1);
    expect(walk.isRiding()).toBe(false);
    expect(camera.position.y).toBeCloseTo(1.65);
  });

  it("is offered through an open side of it, but not through a wall", () => {
    const look = ({ camera, tick, play }: ReturnType<typeof yard>) => {
      // Over the plate, through nothing of the truck, to the floor beyond.
      camera.position.set(-1.8, 1.65, -1.5);
      camera.lookAt(0, 0.7, -1.5);
      tick(0.2);
      return play.current()?.name ?? null;
    };
    expect(look(yard())).toBe("Truck");
    expect(look(yard([block([0.05, 3, 6], [-1, 1.5, 0])]))).toBeNull();
    const hidden = yard();
    hidden.still.clear();
    hidden.walk.invalidateColliders();
    expect(look(hidden)).toBeNull();
  });

  it("offers nothing on a part lying on its side", () => {
    const { use, play } = yard([], { mount: "on_side" });
    expect(use()).toBeNull();
    expect(play.driving()).toBeNull();
  });

  it("casts no stale shadow while it rolls, and settles once it stops", () => {
    const { play, tick, use, settled } = yard();
    use();
    tick(0.1);
    const casting = () => play.root.children.map((mesh) => mesh.castShadow);
    settled.mockClear();
    tick(1, "W");
    expect(settled).toHaveBeenCalledTimes(1);
    expect(casting()).toEqual(casting().map(() => false));
    tick(3, "Space");
    expect(settled).toHaveBeenCalledTimes(2);
    expect(casting()).toEqual(casting().map(() => true));
  });

  it("moves nothing, and asks for no drawing, while it stands still with someone in it", () => {
    const { play, walk, camera, tick, use } = yard();
    use();
    tick(1);
    walk.step(0.02);
    expect(play.step(0.02, walk, camera)).toBe(false);
  });

  it("looks only at the parts to drive that are near, however many the model holds", () => {
    const cost = (parked: number) => {
      const { play, reads, tick } = yard([], { parked });
      expect(play.current()).toMatchObject({ partId: "truck" });
      const before = reads();
      tick(2);
      return reads() - before;
    };
    expect(cost(60)).toBe(cost(0));
  });
});

const BEN = { connection: "ben", name: "Ben" };

/** What arrives of a state after it goes out with a walker's pose. */
function wire(states: readonly (WalkState | undefined)[]): readonly WalkState[] {
  const walk = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: 1.65, states: states.flatMap((s) => (s ? [s] : [])) };
  const { activity } = presenceSchema.parse(JSON.parse(JSON.stringify({ actor: { id: "ben", name: "Ben", kind: "human" }, activity: { kind: "idle", walk } })));
  return activity.kind === "idle" ? activity.walk?.states ?? [] : [];
}

/** A drive forward with the forks up and then a turn, as twelve messages a second. */
function driveOf12(): { readonly said: readonly (readonly WalkState[])[]; readonly box: THREE.Box3; readonly eye: THREE.Vector3; readonly off: readonly WalkState[] } {
  const ben = yard();
  expect(ben.play.said()).toBeUndefined();
  ben.use();
  ben.tick(0.5);
  const said = [wire([ben.play.said()])];
  const legs: Key[][] = [["W", "R"], ["W", "A"], ["Space"]];
  for (const keys of legs) for (let i = 0; i < 12; i++) {
    ben.tick(0.08, ...keys);
    said.push(wire([ben.play.said()]));
  }
  ben.tick(1);
  said.push(wire([ben.play.said()]));
  const out = { said, box: ben.where(), eye: ben.camera.position.clone() };
  ben.use();
  return { ...out, off: wire([ben.play.said()]) };
}

describe("a part someone else in the walk drives", () => {
  it("rolls, turns and lifts smoothly to where they have it, with them in the seat", () => {
    const { said, box, eye } = driveOf12();
    const { play, tick, where, settled } = yard();
    let last = Infinity;
    let most = 0;
    for (const states of said) {
      play.hear(states, BEN);
      for (let i = 0; i < 4; i++) {
        tick(0.02);
        const z = play.seatOf("ben")?.eyes.z ?? Infinity;
        if (last !== Infinity) most = Math.max(most, Math.abs(z - last));
        last = z;
      }
    }
    // Never more than two frames' travel at its top speed.
    expect(most).toBeLessThan(0.16);
    tick(1);
    const at = where();
    for (const end of ["min", "max"] as const) expect(at[end].distanceTo(box[end])).toBeLessThan(0.01);
    expect(at.max.y).toBeGreaterThan(1.2);
    expect(play.seatOf("ben")?.eyes.distanceTo(eye)).toBeLessThan(0.01);
    expect(play.seatOf("ben")?.topM).toBeCloseTo(at.max.y, 1);
    settled.mockClear();
    tick(1);
    expect(settled).not.toHaveBeenCalled();
    expect(play.step(0.02, new GameWalkController(), new THREE.PerspectiveCamera())).toBe(false);
  });

  it("brings along what is fixed to it, the sign on its mast up with the forks", () => {
    const { said, box } = driveOf12();
    const riders = (): WalkRider[] => [
      { mesh: Object.assign(block([0.4, 0.3, 0.02], [0, 0.4, -1.6]), { name: "sign" }), putOn: true, ride: { piece: "forks" } },
      { mesh: Object.assign(block([0.2, 0.2, 0.2], [0, 1.2, 0.5]), { name: "box" }), putOn: true, ride: null },
    ];
    const { play, tick, redraw } = yard([], { riders });
    for (const states of said) { play.hear(states, BEN); tick(0.08); }
    tick(1);
    const at = (name: string) => {
      play.root.updateMatrixWorld(true);
      return play.root.children.find((o) => o.name === name)?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3(NaN);
    };
    const middle = box.getCenter(new THREE.Vector3());
    // Both started within two metres of its middle, which has gone further than that.
    expect(Math.hypot(middle.x, middle.z)).toBeGreaterThan(3);
    for (const name of ["sign", "box"]) expect(Math.hypot(at(name).x - middle.x, at(name).z - middle.z)).toBeLessThan(2);
    // The box stays where it was fixed, and the sign, from 0.4 m, is up with the forks.
    expect(at("box").y).toBeCloseTo(1.2, 2);
    expect(at("sign").y).toBeGreaterThan(0.7);
    const before = at("sign");
    redraw();
    tick(0.1);
    expect(at("sign").distanceTo(before)).toBeLessThan(0.01);
  });

  it("is solid where it is now, and no longer where it was parked", () => {
    const { said, off } = driveOf12();
    const { play, walk, tick, where } = yard();
    for (const states of said) { play.hear(states, BEN); tick(0.08); }
    play.hear(off, BEN);
    tick(1);
    const { x, z } = where().getCenter(new THREE.Vector3());
    const across = (cx: number, cz: number) => new THREE.Raycaster(new THREE.Vector3(cx + 4, 0.6, cz), new THREE.Vector3(-1, 0, 0), 0, 8).intersectObjects(walk.collidersNear(cx, cz, 0.5), false).length;
    expect(across(x, z)).toBeGreaterThan(0);
    expect(Math.hypot(x, z)).toBeGreaterThan(3);
    expect(across(0, 0.5)).toBe(0);
  });

  it("says who is driving and can't be got on, until they get off or leave", () => {
    const [aboard] = driveOf12().said;
    const here = yard();
    here.play.hear(aboard ?? [], BEN);
    here.tick(0.2);
    expect(here.play.current()).toMatchObject({ text: "Ben is driving", idle: true });
    expect(here.use()).toBeNull();
    expect(here.play.driving()).toBeNull();
    here.play.left("ben");
    here.tick(0.2);
    expect(here.play.current()).toMatchObject({ action: "Drive" });
    expect(here.use()).toMatchObject({ state: 1 });
  });

  it("goes to whoever the hub heard first, and the other steps down beside it", () => {
    const { said } = driveOf12();
    const here = yard();
    here.use();
    here.tick(0.5);
    here.play.hear(said[0] ?? [], BEN);
    here.tick(0.1);
    expect(here.play.driving()).toBeNull();
    expect(here.walk.isRiding()).toBe(false);
    expect(here.camera.position.y).toBeCloseTo(1.65);
    for (const states of said) { here.play.hear(states, BEN); here.tick(0.08); }
    expect(here.where().getCenter(new THREE.Vector3()).z).toBeLessThan(-2);
  });

  it("stands at once where it was left for someone who joins, and stays where this walker left it", () => {
    const { box, off } = driveOf12();
    const joiner = yard();
    joiner.play.hear(off, { connection: "casey", name: "Casey" });
    joiner.tick(0.02);
    expect(joiner.where().min.distanceTo(box.min)).toBeLessThan(0.01);
    // They can tell the next person, though they never drove it.
    expect(joiner.play.driveStates()).toEqual(off);
    joiner.play.stop();
    expect(joiner.still.children.every((o) => o.visible)).toBe(true);

    const here = yard();
    here.use();
    here.tick(1, "W");
    here.use();
    const mine = here.where().min.z;
    here.play.hear(off, BEN);
    here.tick(1);
    expect(here.where().min.z).toBeCloseTo(mine);
  });

  it("stands on the floor its driver left it on, far from where it was placed and higher, for someone who joins", () => {
    // One slab where it is placed, a road, and 30 m off three pads that go up 100 mm at a time.
    const far = () => yard([block([6, 0.1, 20], [0, -0.05, -20]), ...[0.1, 0.2, 0.3].map((up, i) => block([20, 2 * up, 14 - i], [0, 0, -31 - i]))], { floor: [20, 0] });
    const ben = far();
    ben.use();
    ben.tick(0.5);
    ben.tick(8.5, "W");
    ben.tick(1.5, "Space");
    const box = ben.where();
    const eye = ben.camera.position.clone();
    expect(box.max.z).toBeLessThan(-29);
    expect(box.min.y).toBeCloseTo(0.4);
    const aboard = wire([ben.play.said()]);
    ben.use();
    const off = wire([ben.play.said()]);
    for (const states of [aboard, off]) {
      const joiner = far();
      joiner.play.hear(states, BEN);
      joiner.tick(0.02);
      const seat = joiner.play.seatOf("ben");
      if (states === aboard) expect(seat?.eyes.distanceTo(eye)).toBeLessThan(0.01);
      for (const seconds of [0, 1]) {
        joiner.tick(seconds);
        expect(joiner.where().min.distanceTo(box.min)).toBeLessThan(0.01);
      }
    }
  });

  it("moves only what its type says can be driven, and only its own controls within their limits", () => {
    const { play, tick, where, still } = yard([], { parked: 1 });
    const state = (id: string, controls: Record<string, number>): WalkState => ({ id, use: "drive", value: 1, drive: { pose: { xMm: 1000, yMm: 0, headingDeg: 0 }, floor: { backMm: 0, frontMm: 0 }, controls } });
    play.hear([state("gone", {}), state("truck", { lift: 1e6, width: 9 })], BEN);
    tick(1);
    expect(where().max.y).toBeCloseTo(1.75);
    expect(play.play.valuesOf("truck")).not.toHaveProperty("width");
    expect(still.children.filter((o) => o.visible).every((o) => o.userData.elementId !== "truck")).toBe(true);
    // Getting on another gives up the first.
    play.hear([state("parked-0", {})], BEN);
    tick(0.1);
    expect(play.seatOf("ben")?.eyes.x).toBeGreaterThan(50);
  });

  it("keeps going when the model is drawn again", () => {
    const { said, box } = driveOf12();
    const { play, tick, where, redraw } = yard();
    said.forEach((states, i) => {
      play.hear(states, BEN);
      if (i === 15) redraw();
      tick(0.08);
    });
    tick(1);
    expect(where().min.distanceTo(box.min)).toBeLessThan(0.01);
  });

  it("stops short of a person standing in its way, and drives round them", () => {
    const person = new THREE.Vector3(0, 0, -5);
    const { tick, use, where, play } = yard([], { people: [person] });
    use();
    tick(3, "W");
    expect(where().min.z).toBeGreaterThan(-5);
    expect(where().min.z).toBeLessThan(-4.4);
    tick(1.5, "S");
    expect(where().min.z).toBeGreaterThan(-4);
    expect(play.driving()).toBe("Truck");
  });
});

/** Forks that anyone beside it can send up too, and a lamp. Both live on the truck, beside its driving. */
const ON_THE_TRUCK: readonly Usable[] = [
  { id: "forks", name: "Forks", trigger: "use", seconds: 2, states: [{ name: "Down", values: { lift: 0 } }, { name: "Up", values: { lift: 1000 } }] },
  { id: "lamp", name: "Lamp", trigger: "use", seconds: 0, states: [{ name: "Off", values: { lamp: 0 } }, { name: "On", values: { lamp: 1 } }] },
];

/** One walker with real driving and real play, joined to the others as the viewer joins them. */
function member(name: string) {
  const here = yard([], { uses: ON_THE_TRUCK });
  const { play, walk, camera } = here;
  const sent: WalkPose[] = [];
  const together = new WalkTogether(new THREE.Scene(), (pose) => { if (pose) sent.push(pose); }, jest.fn(), undefined, undefined, undefined, undefined,
    () => [...play.driveStates(), ...play.play.states().map(({ element: id, use, value }) => ({ id, use, value }))],
    (states, from) => {
      for (const { id: element, use, value } of states) play.play.place({ element, use, value });
      play.hear(states, from);
    }, play);
  return {
    ...here,
    /** Their next message, as it arrives. */
    says: (at: number): WalkPose => {
      together.step(walk, camera, 0.01, at);
      const walkSaid = presenceSchema.parse(JSON.parse(JSON.stringify({ actor: { id: name, name, kind: "human" }, activity: { kind: "idle", walk: sent.at(-1) } }))).activity;
      if (walkSaid.kind !== "idle" || !walkSaid.walk) throw new Error("no walk");
      return walkSaid.walk;
    },
    hears: (from: string, pose: WalkPose, at: number) => together.receive(from, { id: from, name: from, pose }, at),
    stands: () => {
      const { lift = 0, lamp = 0 } = play.play.valuesOf("truck");
      const { x, z } = here.where().getCenter(new THREE.Vector3());
      return { lift, lamp, x: Math.round(x * 20), z: Math.round(z * 20) };
    },
  };
}

describe("someone who joins after a part was driven", () => {
  /** Only one yard has the keys at a time, so Ana drives first and the others only listen. */
  function driven(aboard: boolean) {
    const ana = member("Ana");
    ana.says(0);
    ana.use();
    ana.tick(1, "W", "R");
    ana.play.play.use("truck", "lamp");
    ana.tick(2, "Space");
    if (!aboard) ana.use();
    ana.tick(0.5);
    return ana;
  }
  const hello = (pose: WalkPose): WalkPose => ({ ...pose, x: 30, z: 30, states: undefined });

  it.each([["while they are still at the wheel", true], ["after they got off", false]])("finds it, its forks and its lamp where everyone has them, %s", (_, aboard) => {
    const ana = driven(aboard);
    const before = ana.says(100);
    ana.hears("Jo", hello(before), 110);
    const welcome = ana.says(300);
    expect(welcome.states?.filter((s) => s.drive)).toHaveLength(1);
    const want = ana.stands();
    expect(want).toMatchObject({ lamp: 1 });
    expect(want.lift).toBeGreaterThan(500);
    expect(want.z).toBeLessThan(-20);
    const jo = member("Jo");
    jo.hears("Ana", welcome, 301);
    jo.tick(0.1);
    expect(jo.stands()).toEqual(want);
    expect(jo.play.seatOf("Ana") !== null).toBe(aboard);
    // The same account again, or the driver's next word, moves nothing.
    jo.hears("Ana", ana.says(1500), 1501);
    jo.hears("Ana", welcome, 1502);
    jo.tick(1);
    expect(jo.stands()).toEqual(want);
  });

  it("takes where the truck was left, but keeps the forks as they worked them before hearing", () => {
    const ana = driven(false);
    ana.hears("Jo", hello(ana.says(100)), 110);
    const welcome = ana.says(300);
    const want = ana.stands();
    const back = ana.where().max.z;
    const jo = member("Jo");
    jo.play.play.use("truck", "forks", 1);
    jo.play.play.use("truck", "forks", 0);
    jo.hears("Ana", welcome, 301);
    jo.tick(3);
    expect(jo.stands()).toEqual({ ...want, lift: 0 });
    expect(jo.where().max.z).toBeCloseTo(back);
  });

  it("ends with the forks where they were going when the driver got off, not where they were just then", () => {
    const ana = driven(true);
    ana.play.play.use("truck", "forks", 0);
    ana.tick(0.4);
    expect(ana.stands().lift).toBeGreaterThan(100);
    ana.use();
    // The word that they got off reaches someone who never heard of the forks.
    const off = ana.says(100);
    const jo = member("Jo");
    jo.hears("Ana", off, 101);
    jo.tick(3);
    expect(jo.stands()).toMatchObject({ lift: 0 });
    expect(jo.stands().z).toBeLessThan(-20);
  });

  it("lets a person work the forks while they still ease to where the driver left them", () => {
    const ana = member("Ana");
    ana.use();
    ana.tick(0.5);
    const aboard = ana.says(100);
    ana.tick(1, "R");
    ana.use();
    const off = ana.says(300);
    const jo = member("Jo");
    jo.hears("Ana", aboard, 101);
    jo.tick(0.2);
    jo.hears("Ana", off, 301);
    jo.tick(0.1);
    expect(jo.stands().lift).toBeGreaterThan(0);
    jo.play.play.use("truck", "forks", 0);
    jo.tick(3);
    expect(jo.stands().lift).toBe(0);
  });
});

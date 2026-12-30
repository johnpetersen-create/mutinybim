/**
 * @jest-environment node
 *
 * Driving a part while walking: getting on, steering it with collisions,
 * working its joints, getting off beside it, and everything back at the end.
 */
import * as THREE from "three";
import { asElementId, DEFAULT_SETTINGS, DRIVE_USE_ID, elementsOfKind, executeCommand, partDefinition, partTypeIssues, setPartMeshProvider, withUpgradePolicy, type ModelState, type PartDrive, type PartTypeDefinition, type Usable } from "@permitzip/bim-kernel";
import { showcaseVehicleType } from "@permitzip/bim-first-party/seed";
import { gantryCraneType } from "../../bim-first-party/src/seed/big-mover-gantry-crane";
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
  const wheels = drive.rolled !== undefined && drive.steered !== undefined;
  const all = [box("body", [-500, -1000, 500, 1000], 100, 1000), box("plate", [-400, 1000, 400, 2000], 150, 250), ...(wheels ? [box("wheel", [550, 600, 700, 900], 20, 320)] : [])];
  return partDefinition("Test", {
    typeName: "Truck", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"],
    instanceParams: [{ name: "lift", label: "Lift", kind: "length", unit: "mm", min: 0, max: 1500, default: 0 },
      ...(wheels ? [{ name: "rolled", label: "Rolled", kind: "length" as const, unit: "mm" as const, min: 0, max: 1000, default: 0 }, { name: "steer", label: "Steered", kind: "angle" as const, min: -30, max: 30, default: 0 }] : []),
      ...(drive.controls?.some(({ stroke }) => stroke) ? [{ name: "pump", label: "Pump", kind: "angle" as const, min: 0, max: 360, default: 0 }] : [])],
    source: { kind: "builtin", libraryVersion: "test" }, behaviors: [{ kind: "drive", ...drive }],
    model: {
      schema: 3, id: "truck", referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [],
      sketches: all.map((p) => p.sketch), profiles: all.map((p) => p.profile), features: all.map((p) => p.feature),
      bodies: [{ id: "forks", name: "Forks", features: ["plate_s"] }, ...(wheels ? [{ id: "wheel", name: "Wheel", features: ["wheel_s"] }, { id: "fork", name: "Wheel fork", features: [] }] : [])],
      joints: [{ kind: "prismatic", id: "mast", name: "Mast", parent: "ground", child: "forks", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "lift" } },
        ...(wheels ? [{ kind: "revolute" as const, id: "steering", name: "Steering", parent: "ground", child: "fork", axis: { at: { x: 625, y: 750, z: 170 }, along: "z" as const }, value: { param: "steer" } },
          { kind: "revolute" as const, id: "axle", name: "Axle", parent: "fork", child: "wheel", axis: { at: { x: 625, y: 750, z: 170 }, along: "x" as const }, value: { formula: "-rolled * 0.36" } }] : [])],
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

type Key = "W" | "A" | "S" | "D" | "R" | "F" | "T" | "G" | "U" | "J" | "Space";

/** The truck at the origin, its front toward -z, and a person at its left side facing it. */
function yard(obstacles: readonly THREE.Mesh[] = [], place: { readonly drive?: PartDrive; /** Drive this in place of the truck. */ readonly type?: PartTypeDefinition; /** The walker's eyes at the start. */ readonly at?: readonly [number, number, number]; readonly mount?: "on_side"; readonly floor?: readonly [number, number]; /** This many more of them, far away. */ readonly parked?: number; readonly people?: readonly THREE.Vector3[]; readonly uses?: readonly Usable[]; /** What other parts draw that goes along with it. */ readonly riders?: () => WalkRider[]; readonly shadowsFollow?: boolean } = {}) {
  // One walk has the keys at a time.
  stopAll();
  let model: ModelState = { modelId: "walk-drive", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const definition = place.type ?? truck(place.drive);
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
    people: () => (place.people ?? []).map((feet, i) => ({ connection: `person-${i}`, feet })),
    ...(place.uses ? { usesOf: (id: string) => (id === "truck" ? place.uses ?? [] : []) } : {}),
    settled,
    shadowsFollow: () => place.shadowsFollow === true,
    ...(place.riders ? { riders: (id) => (id === "truck" ? place.riders?.() ?? [] : []) } : {}),
  });
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(...(place.at ?? [-1.8, 1.65, 0.3] as const));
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
    build: (mesh: THREE.Mesh) => { world.push(mesh); },
    remove: () => { model = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "truck")) }; } };
}

/** Towed by someone at its back, their feet half a metre behind it, who pumps the forks up: a stroke for each 250 mm, four a second. */
const TOWED: PartDrive = { ...HOW, onFoot: true, seat: { x: 0, y: -1500, z: 0 }, controls: [{ name: "Forks", param: "lift", perSecond: 1000, stroke: { param: "pump", per: 250 } }] };

/** A bar beside the driver's middle, 1.1 m up and half a metre ahead of the seat. */
const side = (x: number) => ({ kind: "bar", at: [x, 300, 1100] as [number, number, number], out: [0, 0, 1] as [number, number, number], along: [0, 1, 0] as [number, number, number], thicknessMm: 28 });

/** Where what a driver's hand holds is, in the scene and as they see it. */
function heldAt({ play, camera }: { readonly play: WalkPlay; readonly camera: THREE.Camera }, hand: 0 | 1) {
  const hold = play.holding()?.[hand];
  if (!hold) throw new Error("each hand has something to hold");
  hold.frame.updateWorldMatrix(true, false);
  camera.updateMatrixWorld();
  const at = hold.grip.at.clone().applyMatrix4(hold.frame.matrixWorld);
  return { at, seen: at.clone().applyMatrix4(camera.matrixWorldInverse) };
}

describe("driving a part while walking", () => {
  it("shares stationary controls but ignores movement keys and stale vehicle poses", () => {
    const type = { ...truck(), behaviors: [{ ...HOW, kind: "stationary_drive", topSpeedMmPerSec: 0, accelerationMmPerSec2: 0, turnDegPerSec: 0 }] };
    const local = yard([], { type });
    expect(local.play.current()).toMatchObject({ name: "Truck", action: "Operate" });
    local.use();
    local.tick(0.6);
    expect(local.play.current()).toMatchObject({ name: "Truck · R / F Forks", action: "Get off" });
    local.tick(1, "W", "A", "R");
    const said = local.play.said();
    if (!said?.drive) throw new Error("the driver must share the controls");
    expect(said.drive.pose).toEqual({ xMm: 0, yMm: 0, headingDeg: 0 });
    expect(said.drive.controls?.["lift"]).toBeCloseTo(1000);
    const box = local.where();
    const peer = yard([], { type });
    peer.play.hear(wire([{ ...said, drive: { ...said.drive, pose: { xMm: 4000, yMm: 3000, headingDeg: 90 }, floor: { backMm: 500, frontMm: 700 } } }]), BEN);
    peer.tick(2);
    for (const end of ["min", "max"] as const) expect(peer.where()[end].distanceTo(box[end])).toBeLessThan(0.01);
  });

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

  it("checks the game's lock before boarding but always lets the driver get off", () => {
    const { play, tick, use } = yard();
    let locked = true;
    const allows = jest.fn(() => !locked);
    play.allows = allows;
    expect(use()).toBeNull();
    expect(allows).toHaveBeenCalledWith("truck", DRIVE_USE_ID);
    expect(play.driving()).toBeNull();
    locked = false;
    expect(use()).toMatchObject({ local: true, state: 1 });
    tick(0.6);
    locked = true;
    expect(play.current()).toMatchObject({ action: "Get off" });
    expect(use()).toMatchObject({ local: true, state: 0 });
    expect(play.driving()).toBeNull();
    expect(allows).toHaveBeenCalledTimes(2);
  });

  it("gets on, drives off with the person in the seat, and leaves the model alone", () => {
    const { play, camera, still, tick, where, use, model } = yard();
    const before = JSON.stringify(model());
    expect(play.current()).toMatchObject({ partId: "truck", name: "Truck", action: "Drive" });
    expect(play.current()?.driving).toBeUndefined();
    expect(use()).toMatchObject({ local: true });
    expect(play.driving()).toBe("Truck");
    tick(0.6);
    expect(play.current()).toMatchObject({ name: "Truck · R / F Forks · Space Brake", action: "Get off", driving: { partId: "truck", name: "Truck", travels: true, controls: [{ name: "Forks", keys: ["R", "F"] }], stopped: null } });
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
    const here = yard([], { drive: { ...HOW, grips: { left: side(-150), right: side(150) } } });
    const { play, tick, use, redraw } = here;
    expect(play.holding()).toBeNull();
    use();
    tick(0.6);
    const held = play.holding();
    const seen = (hand: 0 | 1) => heldAt(here, hand).seen.toArray();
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

  it("stops at a pipe across its way at any height, up on its raised plate too", () => {
    // The body is 100 to 1,000 off the floor, and the raised plate 1,650 to 1,750.
    for (const [height, key, up] of [[0.3, "W", 0], [0.42, "S", 0], [0.7, "W", 0], [0.85, "S", 0], [0.95, "W", 0], [1.7, "W", 1.6]] as const) {
      const sign = key === "W" ? -1 : 1;
      const { tick, use, where } = yard([block([10, 0.05, 0.05], [0, height, sign * 7])]);
      use();
      if (up) tick(up, "R");
      tick(6, key);
      const met = key === "W" ? -where().min.z + (up || height < 0.26 ? 0 : -1) : where().max.z;
      // Its near face is at 6,975, and the last step found free of it is 80 at most.
      expect(met).toBeLessThan(7);
      expect(met).toBeGreaterThan(6.85);
    }
  });

  it("goes under a pipe that clears it by 30 mm", () => {
    const { tick, use, where } = yard([block([10, 0.05, 0.05], [0, 1.055, -7])]);
    use();
    tick(4, "W");
    expect(where().max.z).toBeLessThan(-7);
  });

  it("raises its forks into nothing overhead, however thin or small, and can lower them again", () => {
    // Over the plate's middle, away from its edges and the lines across it.
    for (const over of [block([2.4, 0.004, 2], [0, 1.4, -1.5]), block([6, 0.03, 0.03], [0, 1.4, -1.3]), block([0.03, 0.03, 0.03], [0.1, 1.4, -1.75])]) {
      const { tick, use, where } = yard([over]);
      use();
      tick(3, "R");
      const under = new THREE.Box3().setFromObject(over).min.y;
      expect(where().max.y).toBeLessThan(under);
      expect(where().max.y).toBeGreaterThan(under - 0.021);
      tick(3, "F");
      expect(where().max.y).toBeCloseTo(1);
    }
  });

  it("finds a pipe that only its own rays can tell of", () => {
    const pipe = block([10, 0.06, 0.06], [0, 0.72, -7]);
    const odd = Object.assign(new THREE.Mesh(new THREE.BoxGeometry(10, 0.06, 0.06), new THREE.MeshBasicMaterial()), { raycast: (ray: THREE.Raycaster, hits: THREE.Intersection[]) => { pipe.updateMatrixWorld(true); pipe.raycast(ray, hits); } });
    odd.position.copy(pipe.position);
    const { tick, use, where } = yard([odd]);
    use();
    tick(6, "W");
    expect(where().min.z).toBeGreaterThan(-8);
  });

  it.each(["consumed", "composing"])("leaves the forks alone for a %s key press", reason => {
    const { tick, use, where } = yard();
    use();
    const event = Object.assign(new Event("keydown", { cancelable: true }), { code: "KeyR", isComposing: reason === "composing" });
    if (reason === "consumed") event.preventDefault();
    window.dispatchEvent(event);
    tick(1.2);
    expect(where().max.y).toBeCloseTo(1);
    tick(1.2, "R");
    expect(where().max.y).toBeGreaterThan(1);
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

  it("puts it back when a game starts over, with its driver on their feet beside it", () => {
    const { play, walk, camera, tick, use, still } = yard();
    use();
    tick(2, "W");
    play.restart(walk);
    expect(play.driving()).toBeNull();
    expect(walk.isRiding()).toBe(false);
    expect(still.children.every((o) => o.visible)).toBe(true);
    const from = camera.position.clone();
    tick(1, "W");
    expect(camera.position.y).toBeCloseTo(1.65);
    expect(camera.position.distanceTo(from)).toBeGreaterThan(1);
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

  it("keeps its shadow as it rolls where shadows follow what moves", () => {
    const { play, tick, use } = yard([], { shadowsFollow: true });
    use();
    tick(0.1);
    tick(1, "W");
    expect(play.root.children.map((mesh) => mesh.castShadow)).not.toContain(false);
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

describe("a part someone walks with", () => {
  const pump = ({ play }: { readonly play: WalkPlay }) => Number(play.play.valuesOf("truck").pump ?? 0);
  const taken = (obstacles: readonly THREE.Mesh[] = [], more: object = {}) => {
    const it = yard(obstacles, { drive: TOWED, ...more });
    it.use();
    it.tick(0.5);
    return it;
  };

  it("is a part type the model accepts", () => expect(partTypeIssues(truck(TOWED))).toEqual([]));

  it("has them on the floor behind it, and lets go of them where they are", () => {
    const { play, walk, camera, tick, use } = taken();
    expect(camera.position.toArray().map((v) => Number(v.toFixed(2)))).toEqual([0, 1.65, 1.5]);
    tick(1, "W");
    const there = camera.position.clone();
    expect(there.z).toBeLessThan(0.5);
    tick(1, "Space");
    const stopped = camera.position.clone();
    use();
    tick(0.1);
    expect(play.driving()).toBeNull();
    expect(walk.isRiding()).toBe(false);
    expect(camera.position.distanceTo(stopped)).toBeLessThan(0.05);
  });

  it("stops for a wall behind them, a beam at their head and the end of the floor, which the part would clear", () => {
    // Their back is 1.8 m behind its middle, and the part's is 1 m.
    for (const [obstacles, floor] of [[[block([8, 3, 0.1], [0, 1.5, 3])], undefined], [[block([8, 0.2, 0.1], [0, 1.65, 3])], undefined], [[], [40, -17.3]]] as const) {
      const { camera, tick } = taken(obstacles, floor ? { floor } : {});
      tick(3, "S");
      expect(camera.position.z).toBeGreaterThan(2.3);
      expect(camera.position.z).toBeLessThan(2.72);
    }
  });

  it("walks them up onto a slab the part is not on yet", () => {
    const { camera, tick, where } = taken([block([8, 0.1, 6], [0, 0.05, 5.2])]);
    tick(0.7, "S");
    tick(1, "Space");
    expect(camera.position.z).toBeGreaterThan(2.2);
    expect(camera.position.y).toBeCloseTo(1.75, 2);
    expect(where().min.y).toBeLessThan(0.15);
  });

  it("can't be taken where they would have no room to stand", () => {
    const { play, walk, use, tick, camera } = yard([block([8, 3, 0.1], [0, 1.5, 1.6])], { drive: TOWED });
    const before = camera.position.clone();
    use();
    tick(0.5);
    expect(play.driving()).toBeNull();
    expect(walk.isRiding()).toBe(false);
    expect(camera.position.distanceTo(before)).toBeLessThan(0.05);
  });

  it("can't be taken while someone else stands at the handle, and can once they step away", () => {
    const people = [new THREE.Vector3(0, 0, 1.5)];
    const { play, walk, use, tick, camera } = yard([], { drive: TOWED, people });
    const before = camera.position.clone();
    use();
    tick(0.5);
    expect(play.driving()).toBeNull();
    expect(walk.isRiding()).toBe(false);
    expect(camera.position.distanceTo(before)).toBeLessThan(0.05);
    // Beside it is close enough to talk, and out of the way.
    people[0]?.set(0.8, 0, 1.5);
    use();
    tick(0.5);
    expect(play.driving()).toBe("Truck");
    expect(walk.isRiding()).toBe(true);
  });

  it("is pumped while its forks go up, for them and for whoever watches, and says nothing of it", () => {
    const ana = taken();
    const said = [wire([ana.play.said()])];
    const seen: number[] = [];
    for (let i = 0; i < 12; i++) { ana.tick(0.08, "R"); seen.push(pump(ana)); said.push(wire([ana.play.said()])); }
    expect(seen.filter((at, i) => at < (seen[i - 1] ?? 0)).length).toBeGreaterThanOrEqual(3);
    ana.tick(0.5);
    expect(pump(ana)).toBe(0);
    for (let i = 0; i < 6; i++) { ana.tick(0.08, "F"); expect(pump(ana)).toBe(0); }
    expect(JSON.stringify(said)).not.toMatch(/pump/);

    const ben = yard([], { drive: TOWED });
    let most = 0;
    for (const states of said) {
      ben.play.hear(states, { connection: "ana", name: "Ana" });
      ben.tick(0.08);
      most = Math.max(most, pump(ben));
    }
    expect(most).toBeGreaterThan(90);
    expect(ben.play.seatOf("ana")).toMatchObject({ standing: true, onFoot: true });
    ben.tick(1.5);
    expect(pump(ben)).toBe(0);
    expect(ben.play.step(0.02, ben.walk, ben.camera)).toBe(false);
  });

  it("finishes the stroke it is in after they let go of it", () => {
    const { tick, use, play } = taken();
    tick(0.1, "R");
    expect(pump({ play })).toBeGreaterThan(0);
    use();
    tick(0.5);
    expect(pump({ play })).toBe(0);
  });
});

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

  it("stops forks lowered almost to the floor short of a person's feet, and its body short of someone standing over them", () => {
    // 50 to 95 mm up, as a forklift's are. They reach from 1 m to 2 m ahead of its middle.
    const low = plated({ from: 50, to: 95 });
    expect(partTypeIssues(low)).toEqual([]);
    const ahead = yard([], { type: low, people: [new THREE.Vector3(0, 0, -5)] });
    ahead.use();
    ahead.tick(3, "W");
    expect(ahead.where().min.z).toBeGreaterThan(-4.76);
    expect(ahead.where().min.z).toBeLessThan(-4.4);

    const over = yard([], { type: low, people: [new THREE.Vector3(0, 0, -1.6)] });
    over.use();
    over.tick(3, "W");
    // The body starts 0.6 m from them and stops 0.25 m short.
    expect(over.where().min.z).toBeGreaterThan(-2.36);
    expect(over.where().min.z).toBeLessThan(-2.1);
    over.tick(1.5, "S");
    expect(over.where().min.z).toBeGreaterThan(-1);
  });
});

/** The truck with its plate at another height, or swinging round a pivot, and its one control as fast and as far as asked. */
function plated({ from, to, most = 1500, perSecond = 1000, swings = false, pivotY = 0 }: { readonly from: number; readonly to: number; readonly most?: number; readonly perSecond?: number; readonly swings?: boolean; readonly pivotY?: number }): PartTypeDefinition {
  const plain = truck({ ...HOW, controls: [{ name: "Forks", param: "lift", perSecond }] });
  const { model } = plain;
  if (!model || !("joints" in model)) throw new Error("the truck should have joints");
  return {
    ...plain,
    instanceParams: plain.instanceParams.map((p) => (p.name !== "lift" ? p : swings ? { name: "lift", label: "Swung left", kind: "angle", min: 0, max: most, default: 0 } : { ...p, max: most })),
    model: {
      ...model,
      features: model.features.map((f) => (f.id === "plate_s" && f.kind === "extrude" ? { ...f, start: from, end: to } : f)),
      joints: model.joints.map((j) => (swings && j.id === "mast" ? { kind: "revolute", id: "mast", name: "Swing", parent: "ground", child: "forks", axis: { at: { x: 0, y: pivotY, z: 0 }, along: "z" }, value: { param: "lift" } } : j)),
    },
  };
}

describe("people under and beside what a driver works", () => {
  const liftOf = ({ play }: { readonly play: WalkPlay }) => Number(play.play.valuesOf("truck").lift ?? 0);
  /** Someone aboard with the control worked as far as it goes, and then a person there. */
  const worked = (type: PartTypeDefinition, person: readonly [number, number, number]) => {
    expect(partTypeIssues(type)).toEqual([]);
    const people: THREE.Vector3[] = [];
    const here = yard([], { type, people });
    here.use();
    here.tick(0.5);
    here.tick(3, "R");
    people.push(new THREE.Vector3(...person));
    return { ...here, people };
  };

  it("stops raised forks above someone who stands under them, with the truck still, and brings them down once they step away", () => {
    const { tick, people, play, where } = worked(plated({ from: 500, to: 600 }), [0, 0, -1.5]);
    const at = where().min.z;
    expect(liftOf({ play })).toBe(1500);
    tick(3, "F");
    // 500 mm up when they are down, and the person is 1.7 m tall.
    expect(liftOf({ play })).toBeGreaterThanOrEqual(1200);
    expect(liftOf({ play })).toBeLessThan(1230);
    expect(where().min.z).toBeCloseTo(at);
    people.length = 0;
    tick(3, "F");
    expect(liftOf({ play })).toBe(0);
  });

  it("doesn't skip over someone in one long step", () => {
    // They stand 700 mm up, so forks down at 500 mm are below them and up at 2.5 m above. One frame goes all the way.
    const { tick, play } = worked(plated({ from: 500, to: 600, most: 2000, perSecond: 100_000 }), [0, 0.7, -1.5]);
    expect(liftOf({ play })).toBe(2000);
    tick(0.02, "F");
    expect(liftOf({ play })).toBeGreaterThanOrEqual(1900);
    tick(1, "F");
    expect(liftOf({ play })).toBeGreaterThanOrEqual(1900);
  });

  it("can raise forks that are already against someone", () => {
    const here = yard([], { people: [new THREE.Vector3(0, 0, -1.5)] });
    here.use();
    here.tick(0.5);
    here.tick(3, "R");
    expect(liftOf(here)).toBe(1500);
  });

  it("works its forks past someone beside them", () => {
    // The plate is 400 mm either side and a person 250 mm.
    const { tick, play } = worked(plated({ from: 500, to: 600 }), [0.67, 0, -1.5]);
    tick(3, "F");
    expect(liftOf({ play })).toBe(0);
  });

  describe("a boom that swings round", () => {
    const boom = (perSecond: number) => plated({ from: 500, to: 600, most: 90, perSecond, swings: true });
    /** From straight ahead to the left. */
    const swung = (perSecond: number, person: readonly [number, number, number]) => {
      const here = yard([], { type: boom(perSecond), people: [new THREE.Vector3(...person)] });
      here.use();
      here.tick(0.5);
      here.tick(3, "R");
      return liftOf(here);
    };

    it.each([["slowly", 45], ["in one long step", 100_000]])("stops at someone in its way, swinging %s", (_, perSecond) => {
      const stopped = swung(perSecond, [-1.06, 0, -1.06]);
      expect(stopped).toBeGreaterThan(1);
      expect(stopped).toBeLessThan(25);
    });

    // At +90° the plate centre (0, 1500) is at (3000, 4500) about the offset pivot,
    // or (-1500, 0) about the origin. Scene z is the negative of model y.
    it.each([
      { turn: "one turn around an offset pivot", pivotY: 4500, degrees: 360, x: 3, z: -4.5 },
      { turn: "four turns around the origin", pivotY: 0, degrees: 1440, x: -1.5, z: 0 },
    ])("stops before reaching a person when one frame requests $turn", ({ pivotY, degrees, x, z }) => {
      const type = plated({ from: 500, to: 600, most: degrees, perSecond: degrees * 50, swings: true, pivotY });
      expect(partTypeIssues(type)).toEqual([]);
      const here = yard([], { type, people: [new THREE.Vector3(x, 0, z)] });
      here.use();
      here.tick(0.5);
      here.tick(0.02, "R");
      expect(liftOf(here)).toBeGreaterThan(0);
      expect(liftOf(here)).toBeLessThan(90);
    });

    it.each([["one look when nobody is near", 30, 1], ["a few looks when somebody is", 1.8, 5]])("takes %s", (_, away, most) => {
      const here = yard([], { type: boom(45), people: [new THREE.Vector3(away, 0, 0)] });
      here.use();
      here.tick(0.5);
      const rig = here.play["rig"]("truck");
      if (!rig) throw new Error("no truck");
      const posed = jest.spyOn(rig, "solid");
      here.tick(0.02, "R");
      const looks = posed.mock.calls.filter(([, values]) => values !== undefined).length;
      expect(looks).toBeGreaterThan(0);
      expect(looks).toBeLessThanOrEqual(most);
    });

    it("goes by someone behind it, or just out of its reach", () => {
      expect(swung(45, [1.06, 0, -1.06])).toBe(90);
      // A box drawn round it square to the truck would reach them halfway.
      expect(swung(45, [-1.75, 0, -1.75])).toBe(90);
    });
  });

  it("goes up with someone standing on it", () => {
    const here = yard([], { people: [new THREE.Vector3(0, 0.25, -1.5)] });
    here.use();
    here.tick(0.5);
    here.tick(1, "R");
    expect(liftOf(here)).toBeGreaterThan(900);
  });

  it("carries a walker who stands on what someone else raises", () => {
    const ana = yard();
    ana.use();
    ana.tick(0.5);
    const said = [wire([ana.play.said()])];
    for (let i = 0; i < 12; i++) { ana.tick(0.08, "R"); said.push(wire([ana.play.said()])); }
    const raised = liftOf(ana) / 1000;
    expect(raised).toBeGreaterThan(0.9);
    const cat = yard([], { at: [0, 0.25 + 1.65, -1.5] });
    expect(cat.camera.position.y).toBeCloseTo(0.25 + 1.65, 2);
    for (const states of said) { cat.play.hear(states, { connection: "ana", name: "Ana" }); cat.tick(0.08); }
    cat.tick(1);
    expect(cat.camera.position.y).toBeCloseTo(0.25 + raised + 1.65, 1);
  });

  it("finds someone at the end of a long boom however fast the truck turns", () => {
    const long = plated({ from: 1000, to: 1100 });
    const { model } = long;
    if (!model || !("joints" in model)) throw new Error("the truck should have joints");
    // 100 mm wide and out to 14 m, so a frame's turn moves its end further than a person is wide.
    const reach = { plate_a: { u: -50, v: 1000 }, plate_b: { u: 50, v: 1000 }, plate_c: { u: 50, v: 14_000 }, plate_d: { u: -50, v: 14_000 } };
    const type: PartTypeDefinition = {
      ...long, behaviors: [{ kind: "drive", ...HOW, turnDegPerSec: 360, turnsInPlace: true }],
      model: { ...model, sketches: model.sketches.map((sketch) => (sketch.id !== "plate" ? sketch : {
        ...sketch, points: sketch.points.map((point) => ({ ...point, ...reach[point.id as keyof typeof reach] })),
        constraints: [{ kind: "fix", point: "plate_a", ...reach.plate_a }, { kind: "fix", point: "plate_c", ...reach.plate_c }],
      })) },
    };
    expect(partTypeIssues(type)).toEqual([]);
    for (const deg of [40, 41, 42, 43]) {
      const turn = THREE.MathUtils.degToRad(deg);
      const here = yard([], { type, people: [new THREE.Vector3(-13.8 * Math.sin(turn), 0, -13.8 * Math.cos(turn))] });
      here.use();
      here.tick(0.5);
      here.tick(1, "A");
      expect(here.play.said()?.drive?.pose.headingDeg).toBeGreaterThan(20);
      expect(here.play.said()?.drive?.pose.headingDeg).toBeLessThan(deg);
    }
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

describe("the Showcase's lift and dock", () => {
  const LEVEL = 1.928;
  const valueOf = ({ play }: { readonly play: WalkPlay }, name: string) => Number(play.play.valuesOf("truck")[name] ?? 0);
  /** Someone who drives the lift, raised level with a floor 2.9 m up. */
  const raised = (obstacles: readonly THREE.Mesh[] = [], people: readonly THREE.Vector3[] = []) => {
    const here = yard(obstacles, { type: showcaseVehicleType("lift"), people });
    here.use();
    here.tick(0.6);
    here.tick(LEVEL / 0.3, "R");
    expect(valueOf(here, "raise")).toBeCloseTo(LEVEL * 1000, -1);
    return here;
  };
  /** Its near edge 100 mm from the lift's side. */
  const floorBeside = () => block([2.4, 0.1, 2.4], [0, 2.85, -1.7]);

  it("lets its driver off onto a floor beside it at the height they are at", () => {
    const { use, tick, camera, play, walk } = raised([floorBeside()]);
    expect(use()).toMatchObject({ local: true });
    expect(play.driving()).toBeNull();
    tick(1);
    expect(camera.position.y).toBeCloseTo(2.9 + 1.65, 1);
    expect(camera.position.z).toBeLessThan(-0.5);
    // They stand on that floor, not on the lift: it goes down without them.
    play.play.use("truck", "call", 1);
    play.play.use("truck", "call", 0);
    tick(8);
    expect(valueOf({ play }, "raise")).toBe(0);
    expect(walk.pose()?.y).toBeCloseTo(2.9, 1);
  });

  it.each([
    ["with nothing beside it", () => []],
    ["with a guard rail along the floor beside it", () => [floorBeside(), block([2.4, 0.04, 0.04], [0, 3.94, -0.55])]],
    ["with a floor beside it a storey lower", () => [block([2.4, 0.1, 2.4], [0, 1.2, -1.7])]],
  ])("leaves its driver standing on the raised platform %s, to ride it down or drive on", (_, obstacles) => {
    const { use, tick, camera, play, walk } = raised(obstacles());
    const x = camera.position.x;
    expect(use()).toMatchObject({ local: true });
    expect(play.driving()).toBeNull();
    tick(1);
    expect(walk.pose()?.y).toBeCloseTo(0.972 + LEVEL, 1);
    expect(Math.abs(camera.position.z)).toBeLessThan(0.1);
    expect(camera.position.x).toBeCloseTo(x, 1);
    // Looking level, over its rails.
    expect(play.current()).toMatchObject({ action: "Drive" });
    play.play.use("truck", "call", 1);
    play.play.use("truck", "call", 0);
    tick(8);
    expect(valueOf({ play }, "raise")).toBe(0);
    expect(walk.pose()?.y).toBeCloseTo(0.972, 1);
    use();
    expect(play.driving()).toBe("Scissor lift");
  });

  it("lets its driver off on the ground when it is down", () => {
    const { use, tick, play, walk } = yard([], { type: showcaseVehicleType("lift") });
    use();
    tick(0.6);
    use();
    tick(1);
    expect(play.driving()).toBeNull();
    expect(walk.pose()?.y).toBeCloseTo(0, 1);
  });

  it("stops its rolled-out deck above someone under it, whether its driver lowers it or a button calls it down", () => {
    const people: THREE.Vector3[] = [];
    const here = raised([], people);
    here.tick(4, "T");
    people.push(new THREE.Vector3(1.5, 0, 0));
    here.tick(8, "F");
    // The deck is 954 mm up when it is down, and they are 1.7 m tall.
    const stopped = valueOf(here, "raise");
    expect(stopped).toBeGreaterThan(740);
    expect(stopped).toBeLessThan(860);
    here.use();
    here.play.play.use("truck", "call", 1);
    here.tick(1);
    here.play.play.use("truck", "call", 0);
    here.tick(9);
    expect(valueOf(here, "raise")).toBeGreaterThan(740);
    expect(valueOf(here, "raise")).toBeLessThan(860);
    people.length = 0;
    here.tick(9);
    expect(valueOf(here, "raise")).toBe(0);
  });

  it("lifts whoever stands on its platform when a button calls it", () => {
    const here = yard([], { type: showcaseVehicleType("lift"), people: [new THREE.Vector3(0, 0.972, 0)] });
    here.play.play.use("truck", "call", 1);
    here.tick(8);
    expect(valueOf(here, "raise")).toBe(1928);
  });

  // In front of the dock, where the lip folds out at chest height.
  it.each([
    ["someone else", { people: [new THREE.Vector3(0.5, 0, 0)] }],
    ["the walker here", { at: [0.5, 1.65, 0] as const }],
  ])("stops the dock's lip short of %s", (_, place) => {
    const here = yard([], { type: showcaseVehicleType("dock"), ...place });
    here.play.play.use("truck", "level", 1);
    here.tick(20);
    // The lip folds out from 40 to 65.
    expect(valueOf(here, "cycle")).toBeGreaterThan(40);
    expect(valueOf(here, "cycle")).toBeLessThan(65);
    if ("people" in place) place.people.length = 0;
    else here.camera.position.x = 6;
    here.tick(8);
    expect(valueOf(here, "cycle")).toBe(100);
  });

  it("doesn't skip over them in one long frame, and costs one look when nobody is near", () => {
    const people = [new THREE.Vector3(0.5, 0, 0)];
    const here = yard([], { type: showcaseVehicleType("dock"), people });
    here.play.play.use("truck", "level", 1);
    here.play.step(30, here.walk, here.camera);
    expect(valueOf(here, "cycle")).toBeLessThan(65);
    people[0]?.set(40, 0, 0);
    here.camera.position.set(-40, 1.65, 0);
    const rig = here.play["rig"]("truck");
    if (!rig) throw new Error("no dock");
    const posed = jest.spyOn(rig, "solid");
    here.play.step(0.02, here.walk, here.camera);
    expect(posed).toHaveBeenCalledTimes(1);
  });

  it("goes on past whoever moves a part by hand, and stops for anyone else", () => {
    const swing: PartTypeDefinition = {
      ...plated({ from: 500, to: 600, most: 90, swings: true }), behaviors: [],
      interactions: [{ id: "swing", name: "Boom", trigger: "use", seconds: 1, states: [{ name: "Ahead", values: { lift: 0 } }, { name: "Left", values: { lift: 90 } }] }],
    };
    const by = (connection: string) => {
      const here = yard([], { type: swing, at: [4, 1.65, 4], people: [new THREE.Vector3(-1.06, 0, -1.06)] });
      expect(here.play.receive("truck", "swing", 1, new THREE.Vector3(-1.06, 1.65, -1.06), undefined, connection)).toBe(true);
      here.tick(2);
      return valueOf(here, "lift");
    };
    expect(by("person-0")).toBe(90);
    expect(by("someone else")).toBeLessThan(25);
  });
});

describe("a part with stationary controls", () => {
  const standing = (definition: PartTypeDefinition): PartTypeDefinition =>
    ({ ...definition, behaviors: [{ ...HOW, kind: "stationary_drive", topSpeedMmPerSec: 0, accelerationMmPerSec2: 0, turnDegPerSec: 0 }] });
  const liftOf = ({ play }: { readonly play: WalkPlay }) => Number(play.play.valuesOf("truck").lift ?? 0);
  const ANA = { connection: "ana", name: "Ana" };
  /** The first anyone hears of somebody who got on and has touched nothing. */
  const justOn = (type: PartTypeDefinition, at?: readonly [number, number, number]) => {
    const ana = yard([], { type, ...(at ? { at } : {}) });
    expect(ana.use()).toMatchObject({ state: 1 });
    ana.tick(0.2);
    return wire([ana.play.said()]);
  };
  const onCrane = () => justOn(gantryCraneType(), [0, 1.65, 4]);
  /** Over the plate, which is 250 mm up at its top. Its underside is at 1,000 mm. */
  const slab = () => block([4, 0.1, 1.5], [0, 1.05, -2.2]);
  /** Reaches 100 mm into the side of the body, and nowhere near the plate. */
  const beside = () => block([0.5, 0.6, 0.5], [0.65, 0.5, 0.5]);

  it("is as solid as before to someone who hears that somebody got on", () => {
    const type = standing(truck());
    const aboard = justOn(type);
    const across = (told: boolean) => {
      const ben = yard([], { type });
      if (told) ben.play.hear(aboard, ANA);
      ben.camera.rotation.set(0, -Math.PI / 2, 0);
      ben.tick(3, "W");
      return ben.camera.position.x;
    };
    expect(across(false)).toBeLessThan(-0.5);
    expect(across(true)).toBeCloseTo(across(false), 3);
  });

  it.each([
    ["R", "travel", 900], ["F", "travel", -900],
    ["T", "trolley", 900], ["G", "trolley", -900],
    ["U", "raise", 2300], ["J", "raise", 1300],
  ] as const)("runs the real gantry cab key %s for one second", (key, param, value) => {
    const here = yard([], { type: gantryCraneType(), at: [0, 1.65, 4] });
    expect(here.use()).toMatchObject({ state: 1 });
    here.tick(0.2);
    here.tick(1, key);
    expect(here.play.play.valuesOf("truck")[param]).toBeCloseTo(value);
    expect(here.play.current()?.text ?? "").not.toContain("contact depth");
  });

  it.each(["redraw", "handoff"])("keeps the gantry wheels rolling over the floor after a %s", (event) => {
    const aboard = event === "handoff" ? onCrane() : null;
    const here = yard([], { type: gantryCraneType(), at: [0, 1.65, 4] });
    if (aboard) {
      here.play.hear(aboard, ANA);
      here.tick(0.2);
      expect(here.use()).toBeNull();
      here.play.left("ana");
      // Take over before the next frame clears the departed operator.
    }
    expect(here.use()).toMatchObject({ state: 1 });
    here.tick(0.2);
    if (event === "redraw") here.redraw();
    // At 180 mm the wheel's rotated bounds reach below the floor, but its rim stays 85 mm above it.
    here.tick(0.2, "R");
    expect(here.play.play.valuesOf("truck").travel).toBeCloseTo(180);
    expect(here.play.current()?.text ?? "").not.toContain("contact depth");
  });

  it("still stops the redrawn gantry against a block at wheel height", () => {
    const here = yard([block([0.1, 0.1, 0.1], [6.05, 0.37, -1.8])], { type: gantryCraneType(), at: [0, 1.65, 4] });
    expect(here.use()).toMatchObject({ state: 1 });
    here.tick(0.2);
    here.redraw();
    here.tick(0.2, "R");
    expect(here.play.play.valuesOf("truck").travel ?? 0).toBe(0);
    expect(here.play.current()?.text).toContain("contact depth not proven");
  });

  it("offers the crane's levers on the ground while somebody is aboard, and after", () => {
    const aboard = onCrane();
    const ben = yard([], { type: gantryCraneType(), at: [0, 1.65, 4] });
    const travel = () => {
      // On the side of the levers away from the crane, looking at the red knob.
      ben.camera.position.set(-4.22, 1.65, 8.2);
      ben.camera.lookAt(-4.22, 1.3, 7.2);
      ben.tick(0.2);
      return ben.play.current();
    };
    const offered = { interactionId: "travel", action: "Send far" };
    expect(travel()).toMatchObject(offered);
    ben.play.hear(aboard, ANA);
    expect(travel()).toMatchObject(offered);
    ben.play.left("ana");
    expect(travel()).toMatchObject(offered);
    expect(ben.use()).toMatchObject({ state: 2 });
  });

  it("holds up whoever stands on it when the first word of somebody aboard arrives", () => {
    const aboard = onCrane();
    // On the landing behind the cab, 3.7 m up.
    const ben = yard([], { type: gantryCraneType(), at: [-5, 3.7 + 1.65, 1.7] });
    ben.play.hear(aboard, ANA);
    ben.tick(0.02, "Space");
    ben.tick(2);
    expect(ben.camera.position.y).toBeCloseTo(5.35, 2);
    // With nothing under them they couldn't take a step.
    const from = ben.camera.position.clone();
    ben.tick(0.3, "W");
    expect(ben.camera.position.distanceTo(from)).toBeGreaterThan(0.05);
    expect(ben.camera.position.y).toBeCloseTo(5.35, 2);
  });

  it("stops its controls at what it wasn't touching, though it was placed against something", () => {
    const raised = (obstacles: readonly THREE.Mesh[]) => {
      const here = yard(obstacles, { type: standing(truck()) });
      here.use();
      here.tick(0.5);
      here.tick(3, "R");
      return liftOf(here);
    };
    expect(raised([beside()])).toBe(1500);
    const stopped = raised([slab()]);
    expect(stopped).toBeGreaterThan(600);
    expect(stopped).toBeLessThan(800);
    expect(raised([slab(), beside()])).toBe(stopped);
  });

  it("does not drive farther into the same obstacle from an existing contact", () => {
    // At lift 0, plate y=150..250 mm, obstacle y=190..590 mm; overlap 60 mm.
    // At lift 20 mm, overlap is 80 mm and contact is with the SAME obstacle.
    const here = yard([block([0.4, 0.4, 0.4], [0, 0.39, -1.5])], { type: standing(truck()) });
    here.use();
    here.tick(0.5);
    expect(liftOf(here)).toBe(0);
    here.tick(0.02, "R");
    expect(liftOf(here)).toBe(0);
  });

  it("refuses starting contact that goes deeper at a tangent, even before the old sparse probe sees it", () => {
    const here = yard([block([0.4, 0.4, 0.4], [0, 0.45, -1.5])], { type: standing(truck()) });
    here.use();
    here.tick(0.5);
    here.tick(0.02, "R");
    expect(liftOf(here)).toBe(0);
    expect(here.play.current()?.text).toContain("deepen contact");
  });

  it("checks every existing contact and reports unsupported depth", () => {
    const down = block([0.4, 0.4, 0.4], [-0.21, 0.2, -1.5]);
    const up = block([0.4, 0.4, 0.4], [0.21, 0.39, -1.5]);
    const opposed = yard([down, up], { type: standing(truck()) });
    opposed.use();
    opposed.tick(0.5);
    opposed.tick(0.02, "R");
    expect(liftOf(opposed)).toBe(0);
    const notBox = new THREE.Mesh(new THREE.SphereGeometry(0.2), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    notBox.position.set(0, 0.39, -1.5);
    const unknown = yard([notBox], { type: standing(truck()) });
    unknown.use();
    unknown.tick(0.5);
    unknown.tick(0.02, "R");
    expect(liftOf(unknown)).toBe(0);
    expect(unknown.play.current()?.text).toContain("contact depth not proven");
  });

  it("works its way out of what it was placed in, and is stopped by that too once it is out", () => {
    // The plate starts inside this, 150 to 250 mm up, and is clear of it from 400 mm.
    const here = yard([block([0.4, 0.4, 0.4], [0, 0.2, -1.5])], { type: standing(truck()) });
    here.use();
    here.tick(0.5);
    here.tick(1, "R");
    expect(liftOf(here)).toBeCloseTo(1000, -1);
    here.tick(3, "F");
    expect(liftOf(here)).toBeGreaterThan(150);
    expect(liftOf(here)).toBeLessThan(300);
  });

  it("can be worked clear of what a use of its own sent it into, and stops there from then on", () => {
    // A button isn't stopped by a slab, only by a person.
    const here = yard([slab()], { type: standing(truck()), uses: [{ id: "forks", name: "Forks", trigger: "use", seconds: 1, states: [{ name: "Down", values: { lift: 0 } }, { name: "Up", values: { lift: 800 } }] }] });
    here.use();
    here.tick(0.5);
    here.play.play.use("truck", "forks", 1);
    here.tick(1.2);
    expect(liftOf(here)).toBe(800);
    here.tick(0.5, "F");
    expect(liftOf(here)).toBeLessThan(400);
    here.tick(3, "R");
    expect(liftOf(here)).toBeLessThan(800);
  });
});

describe("a seat that moves, and wheels that turn", () => {
  const LIFT: PartDrive = { ...HOW, seat: { x: 0, y: 1500, z: 250 }, seatBody: "forks", standing: true };
  const WHEELS: PartDrive = { ...HOW, rolled: "rolled", steered: "steer" };
  const wheel = ({ play }: { readonly play: WalkPlay }) => {
    const { rolled = 0, steer = 0 } = play.play.valuesOf("truck");
    return { rolled: Number(rolled), steer: Number(steer) };
  };

  it.each([["lift", LIFT], ["wheels", WHEELS]])("is a part type the model accepts: %s", (_, drive) => expect(partTypeIssues(truck(drive))).toEqual([]));

  it("takes the driver up with what they stand on, though the part stands still", () => {
    const { use, tick, camera, model } = yard([], { drive: LIFT });
    const before = model();
    use();
    tick(0.5);
    // On their feet on the plate, 250 mm up.
    expect(camera.position.y).toBeCloseTo(0.25 + 1.65, 2);
    const { x, z } = camera.position;
    tick(1, "R");
    expect(camera.position.y).toBeCloseTo(1.25 + 1.65, 1);
    expect([camera.position.x, camera.position.z]).toEqual([expect.closeTo(x), expect.closeTo(z)]);
    tick(3, "F");
    expect(camera.position.y).toBeCloseTo(0.25 + 1.65, 2);
    expect(model()).toBe(before);
  });

  it.each([["a platform that goes up", false], ["a cab that turns", true]])("keeps their hands on what they hold, on %s", (_, swings) => {
    const moving = plated({ from: 150, to: 250, most: swings ? 90 : 1500, perSecond: swings ? 45 : 1000, swings });
    const type: PartTypeDefinition = {
      ...moving,
      behaviors: [{ kind: "drive", ...HOW, seatBody: "forks", standing: !swings, controls: [{ name: "Up", param: "lift", perSecond: swings ? 45 : 1000 }], grips: { left: side(-150), right: side(150) } }],
    };
    expect(partTypeIssues(type)).toEqual([]);
    const here = yard([], { type });
    here.use();
    here.tick(0.6);
    const held = here.play.holding();
    const before = ([0, 1] as const).map((hand) => heldAt(here, hand));
    const same = () => {
      expect(here.play.holding()).toBe(held);
      for (const hand of [0, 1] as const) expect(heldAt(here, hand).seen.distanceTo(before[hand]?.seen ?? new THREE.Vector3(NaN))).toBeLessThan(0.02);
    };
    here.tick(1, "R");
    // It went with them, though the part stands still.
    for (const hand of [0, 1] as const) expect(heldAt(here, hand).at.distanceTo(before[hand]?.at ?? new THREE.Vector3(NaN))).toBeGreaterThan(swings ? 0.2 : 0.9);
    same();
    here.tick(1, "W", "A");
    same();
    here.redraw();
    same();
  });

  it("takes them along when someone beside it sends it up, and shows others the same", () => {
    const ana = yard([], { drive: LIFT, uses: ON_THE_TRUCK });
    ana.use();
    ana.tick(0.5);
    ana.play.play.use("truck", "forks", 1);
    ana.tick(2.5);
    expect(ana.camera.position.y).toBeCloseTo(1.25 + 1.65, 2);
    const eye = ana.camera.position.clone();
    const states = wire([ana.play.said()]);
    const ben = yard([], { drive: LIFT, uses: ON_THE_TRUCK });
    ben.play.hear(states, { connection: "ana", name: "Ana" });
    ben.tick(0.1);
    const seat = ben.play.seatOf("ana");
    expect(seat?.standing).toBe(true);
    expect(seat?.eyes.distanceTo(eye)).toBeLessThan(0.01);
  });

  it("raises the driver of the Showcase's scissor lift from the ground to the top while it stands still, and whoever watches sees it", () => {
    const type = showcaseVehicleType("lift");
    const ana = yard([], { type });
    const before = ana.model();
    expect(ana.use()).toMatchObject({ local: true });
    ana.tick(0.6);
    const low = ana.camera.position.clone();
    expect(low.y).toBeCloseTo(0.972 + 1.65, 2);
    ana.tick(1, "R");
    expect(ana.camera.position.y - low.y).toBeCloseTo(0.3, 1);
    // They stand on the deck that rolls out, so it takes them, and its controls, with it.
    const rising = ana.camera.position.clone();
    ana.tick(1, "T");
    expect(ana.camera.position.distanceTo(rising)).toBeCloseTo(0.25, 1);
    const out = ana.camera.position.clone();
    ana.tick(17, "R");
    expect(ana.camera.position.y - low.y).toBeCloseTo(4.84, 2);
    expect([ana.camera.position.x, ana.camera.position.z]).toEqual([expect.closeTo(out.x), expect.closeTo(out.z)]);
    expect(ana.model()).toBe(before);
    const top = ana.camera.position.clone();
    const said = wire([ana.play.said()]);
    const ben = yard([], { type });
    ben.play.hear(said, { connection: "ana", name: "Ana" });
    ben.tick(0.1);
    const seat = ben.play.seatOf("ana");
    expect(seat?.standing).toBe(true);
    expect(seat?.eyes.distanceTo(top)).toBeLessThan(0.01);
  });

  it("turns and steers its wheels for the driver and for whoever watches, and saves nothing of it", () => {
    const ana = yard([], { drive: WHEELS });
    const before = ana.model();
    ana.use();
    ana.tick(0.5);
    const said = [wire([ana.play.said()])];
    for (let i = 0; i < 18; i++) { ana.tick(0.08, "W", "A"); said.push(wire([ana.play.said()])); }
    expect(wheel(ana).steer).toBe(30);
    expect(wheel(ana).rolled).toBeGreaterThan(0);
    // How far they rolled, whoever watches sees for themselves.
    expect(JSON.stringify(said)).not.toMatch(/rolled/);
    expect(ana.model()).toBe(before);
    ana.tick(0.5, "Space");
    expect(wheel(ana).steer).toBe(0);
    const stopped = wire([ana.play.said()]);

    // A version that doesn't say how it is steered leaves it to be read from how it turned.
    const older = said.map((states) => states.map(({ drive, ...state }) => ({ ...state, ...(drive ? { drive: { ...drive, steer: undefined } } : {}) })));
    for (const heard of [said, older]) {
      const ben = yard([], { drive: WHEELS });
      let most = 0;
      let turned = false;
      for (const states of heard) {
        const was = wheel(ben).rolled;
        ben.play.hear(states, { connection: "ana", name: "Ana" });
        ben.tick(0.08);
        most = Math.max(most, wheel(ben).steer);
        turned ||= wheel(ben).rolled !== was;
      }
      expect(most).toBeGreaterThan(20);
      expect(turned).toBe(true);
      ben.play.hear(heard === said ? stopped : [], { connection: "ana", name: "Ana" });
      ben.tick(1.5);
      expect(wheel(ben).steer).toBe(0);
      // At rest it asks for no more drawing.
      expect(ben.play.step(0.02, ben.walk, ben.camera)).toBe(false);
    }
  });

  it("shows whoever watches a wheel held over at a standstill, and straight again once it is let go or they leave", () => {
    const ana = yard([], { drive: WHEELS });
    ana.use();
    ana.tick(0.5);
    const legs = ([["A"], ["D"], [], ["A"]] as const).map((keys) => Array.from({ length: 18 }, () => {
      ana.tick(0.08, ...keys);
      return wire([ana.play.said()]);
    }));
    const ben = yard([], { drive: WHEELS });
    const at = legs.map((leg) => {
      for (const states of leg) {
        ben.play.hear(states, { connection: "ana", name: "Ana" });
        ben.tick(0.08);
      }
      return wheel(ben).steer;
    });
    expect(at).toEqual([30, -30, 0, 30]);
    expect(wheel(ben).rolled).toBe(0);
    ben.play.left("ana");
    ben.tick(1.5);
    expect(wheel(ben).steer).toBe(0);
  });

  it("turns a hand with the wheel its grip is on, and keeps the other with the seat", () => {
    // It steers about (625, 750), 30 degrees at most.
    const [r, z] = [165, 1180];
    const on = { kind: "bar" as const, at: [625 - r, 750, z] as [number, number, number], out: [0, 0, 1] as [number, number, number], along: [0, 1, 0] as [number, number, number] };
    const type = truck({ ...WHEELS, grips: { left: { ...on, body: "fork" }, right: on } });
    expect(partTypeIssues(type)).toEqual([]);
    const here = yard([], { type });
    here.use();
    here.tick(0.6);
    const held = here.play.holding();
    const straight = heldAt(here, 0).seen;
    const gone = (hand: 0 | 1) => heldAt(here, hand).seen.distanceTo(straight);
    expect(gone(1)).toBeLessThan(1e-6);
    here.tick(1.5, "W", "A");
    expect(wheel(here).steer).toBe(30);
    // To the left: its far left comes back toward the driver.
    expect(gone(0)).toBeCloseTo(2 * (r / 1000) * Math.sin(Math.PI / 12), 3);
    expect(heldAt(here, 0).seen.z).toBeGreaterThan(straight.z + 0.05);
    expect(gone(1)).toBeLessThan(0.001);
    here.redraw();
    expect(gone(0)).toBeCloseTo(2 * (r / 1000) * Math.sin(Math.PI / 12), 3);
    here.tick(1.5, "Space");
    expect(gone(0)).toBeLessThan(0.001);
    expect(here.play.holding()).toBe(held);
  });

  it("stays at the wheel while others build, and still stops for a person in front of the forks", () => {
    const people: THREE.Vector3[] = [];
    const here = yard([], { drive: { ...WHEELS, grips: { left: side(-150), right: side(150) } }, people });
    const { play, camera, tick } = here;
    const changed = () => { here.build(block([4, 2, 0.1], [12, 1, 0])); here.redraw(); };
    here.use();
    tick(0.5);
    tick(0.7, "W", "A");
    const [steer, hands, at] = [wheel(here).steer, play.holding(), camera.position.clone()];
    const seen = heldAt(here, 0).seen;
    expect(steer).toBeGreaterThan(20);
    changed();
    expect(play.driving()).toBe("Truck");
    expect(wheel(here).steer).toBe(steer);
    expect(play.holding()).toBe(hands);
    expect(heldAt(here, 0).seen.distanceTo(seen)).toBeLessThan(1e-6);
    tick(0.1, "W", "A");
    // It never slowed down for the edit: at 4 m/s2 it has been going for 0.7 s.
    expect(camera.position.distanceTo(at)).toBeGreaterThan(0.2);
    tick(1, "Space");

    // The driver sits 200 mm behind the middle, and the forks end 2 m ahead of it.
    const ahead = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
    const person = camera.position.clone().addScaledVector(ahead, 3.2).setY(0);
    people.push(person);
    tick(0.2, "W");
    changed();
    tick(3, "W");
    const gap = Math.hypot(person.x - camera.position.x, person.z - camera.position.z) - 2.2;
    expect(play.driving()).toBe("Truck");
    expect(gap).toBeGreaterThan(0.1);
    expect(gap).toBeLessThan(0.6);
    // Once they step away it goes on.
    people.length = 0;
    tick(1, "W");
    expect(camera.position.distanceTo(person)).toBeLessThan(2.2);
  });

  it("straightens its wheels after the driver gets off, then rests", () => {
    const { play, use, tick, walk, camera, settled } = yard([], { drive: WHEELS });
    use();
    tick(0.5);
    tick(0.4, "A");
    use();
    expect(play.driving()).toBeNull();
    const at = () => Number(play.play.valuesOf("truck").steer);
    expect(at()).toBeGreaterThan(5);
    tick(0.5);
    expect(at()).toBe(0);
    settled.mockClear();
    tick(0.5);
    expect(settled).not.toHaveBeenCalled();
    expect(play.step(0.02, walk, camera)).toBe(false);
  });

  it("can still work its forks and drive off after steering hard beside a wall", () => {
    // The wheel sticks out to 700 mm; steered it would reach past this wall's face.
    const { use, tick, where, play } = yard([block([0.1, 2, 6], [0.78, 1, 0])], { drive: WHEELS });
    use();
    tick(0.5);
    for (let i = 0; i < 10; i++) tick(0.1, "A", "R");
    expect(Number(play.play.valuesOf("truck").lift)).toBeGreaterThan(500);
    const z = where().min.z;
    tick(1, "W");
    expect(where().min.z).toBeLessThan(z - 1);
  });

  it("still stops at the wall for someone who gets back on there before its wheels are straight", () => {
    const { use, tick, play, camera, where } = yard([block([0.1, 2, 6], [0.78, 1, 0])], { drive: WHEELS });
    use();
    tick(0.5);
    tick(1, "A");
    use();
    camera.position.set(-1.8, 1.65, 0.3);
    camera.lookAt(0, 0.7, 0.3);
    tick(0.02);
    expect(Math.abs(Number(play.play.valuesOf("truck").steer))).toBeGreaterThan(20);
    use();
    expect(play.driving()).toBe("Truck");
    tick(0.5);
    // Toward the wall, whose face is at 730 mm.
    tick(2, "W", "D");
    expect(where().max.x).toBeLessThan(0.9);
  });
});

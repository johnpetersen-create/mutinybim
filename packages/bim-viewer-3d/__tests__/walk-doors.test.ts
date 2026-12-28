/** @jest-environment jsdom */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ColliderSpatialIndex, resolveHorizontalSlide } from "../src/game-walk";
import { liveStandingOf } from "../src/live-display";
import { elementSolids, modelSolids, type Solid } from "../src/native-geometry";
import { DrawMeshes } from "../src/draw-meshes";
import { PartPlay, UsableIndex, usablesOf } from "@permitzip/bim-kernel";
import { WalkUse, walkTargets } from "../src/walk-use";
import type { WalkMoverMotion } from "../src/walk-mover-point";
import { walkMover } from "../src/walk-movers";

installFirstPartyAddOns();

function fixture(operation: string, curtain = false, pocket = false) {
  const m = twoLevels("walk-doors");
  m.ok({
    type: "create_element", elementId: "wall", kind: "wall", levelId: "L1",
    size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4800, y: 0 } },
    ...(curtain ? { values: { "architecture.wall_function": "CURTAIN" } } : {}),
  });
  m.ok({
    type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall",
    mark: "D", s: 2400, side: -1, size: { widthMm: 1800, heightMm: 2100 },
    values: { "architecture.door_operation": operation, "architecture.door_pocket": pocket,
      "architecture.glazed_leaf": curtain || operation === "SINGLE_SWING_RIGHT" || operation.startsWith("SWING_FIXED") },
  });
  const solids = elementSolids(m.head.elements.door!, undefined, m.head);
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const glass = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const finish = (s: Solid) => s.group === "glazing" ? glass : material;
  const bodies = [...elementSolids(m.head.elements.wall!, undefined, m.head), ...solids].map(s => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(s.mesh!.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(s.mesh!.indices, 1));
    const mesh = new THREE.Mesh(geometry, finish(s));
    mesh.position.set(...s.center);
    return mesh;
  });
  const scene = new THREE.Scene();
  const colliders = new THREE.Group();
  const index = new ColliderSpatialIndex();
  const rebuild = () => index.rebuild(bodies);
  rebuild();
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(2.4, 1.65, 2);
  let motion: WalkMoverMotion | undefined;
  const clear = (_target: unknown, at: THREE.Vector3) => {
    const to = at.clone().sub(camera.position);
    const ray = new THREE.Raycaster(camera.position, to.clone().normalize(), 0, to.length() - .25);
    return ray.intersectObjects(index.query(camera.position.x, camera.position.z, 3), false).length === 0;
  };
  const use = new WalkUse(scene, camera, document.createElement("canvas"), clear, jest.fn());
  const door = bodies.slice(-solids.length);
  use.setTargets(walkTargets(["door"], {
    usesOf: id => usablesOf(m.head.elements, id),
    markOf: () => "D", solids: () => solids, shown: () => true,
    open(id, action, drawn, mover) {
      const active = mover.start?.({ elementId: id, scene, colliders, how: action.how,
        solids: drawn, material: finish, meshes: () => [], take: () => [] });
      if (!active) throw Error("missing mover");
      motion = active;
      for (const mesh of door) mesh.visible = false;
      index.setMovers(colliders.children.filter((child): child is THREE.Mesh => child instanceof THREE.Mesh));
      const built = index.builds;
      return { door: active, restore() {
        active.dispose();
        motion = undefined;
        index.setMovers([]);
        for (const mesh of door) mesh.visible = true;
        if (index.builds !== built) rebuild();
      } };
    },
  }));
  const advance = (n = 14) => {
    for (let i = 0; i < n; i++) use.step(.1);
  };
  const press = (options: KeyboardEventInit = {}, target: EventTarget = window) => {
    target.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyE", bubbles: true, ...options }));
    advance();
  };
  const sweep = (origin: THREE.Vector3, delta: THREE.Vector3) => resolveHorizontalSlide(origin, delta, bodies, .32, index);
  const through = (x = 2.4) => sweep(new THREE.Vector3(x, 1.65, 2), new THREE.Vector3(0, 0, -3)).z;
  const hit = (x: number) => new THREE.Raycaster(new THREE.Vector3(x, 1.4, 2), new THREE.Vector3(0, 0, -1), 0, 3)
    .intersectObjects(index.query(x, 0, 3), false)[0]?.object;
  return { camera, use, press, bodies, door, solids, index, rebuild, advance, through, sweep, hit, glass, active: () => motion };
}

it("opens a glazed pair across its meeting gap, passes the storefront and closes from inside", () => {
  const { camera, use, press, index, rebuild, through, hit, glass } = fixture("DOUBLE_DOOR_SINGLE_SWING", true);
  try {
    expect(through()).toBeGreaterThan(-2);
    for (const x of [2, 2.8]) expect(hit(x)).toMatchObject({ material: glass });
    const before = index.builds;
    press();
    expect(index.builds).toBe(before);
    expect(through()).toBeCloseTo(-3);
    for (const x of [2, 2.8]) expect(hit(x)).toBeUndefined();
    rebuild();
    expect(through()).toBeCloseTo(-3);
    camera.position.z = -1;
    camera.lookAt(2.4, 1.65, 0);
    press();
    expect(through()).toBeGreaterThan(-2);
    expect(use.pending).toMatchObject({ id: "door", value: 0, seq: 2 });
  } finally { use.dispose(); }
});

it("respects range, obstructions, focus and repeat, then restores rails and glass on exit", () => {
  const { camera, use, press, bodies, door, active, sweep, rebuild, hit, glass } = fixture("SINGLE_SWING_RIGHT");
  const input = document.body.appendChild(document.createElement("input"));
  try {
    camera.position.z = 4;
    press();
    expect(active()).toBeUndefined();
    camera.position.z = 2;
    const blocker = new THREE.Mesh(new THREE.BoxGeometry(1, 2, .1), new THREE.MeshBasicMaterial());
    blocker.position.set(2.4, 1, 1);
    bodies.push(blocker);
    rebuild();
    press();
    expect(active()).toBeUndefined();
    blocker.visible = false;
    rebuild();
    press({}, input);
    press({ ctrlKey: true });
    expect(active()).toBeUndefined();
    press();
    press({ repeat: true });
    expect(use.pending).toMatchObject({ id: "door", value: 1, seq: 1 });
    expect(door.every(mesh => !mesh.visible)).toBe(true);
    expect(sweep(camera.position.clone().setZ(1), new THREE.Vector3(2, 0, 0)).x).toBeCloseTo(.5035, 2);
  } finally {
    input.remove();
    use.dispose();
  }
  expect(door.every(mesh => mesh.visible)).toBe(true);
  expect(hit(2.4)).toMatchObject({ material: glass });
});

it("returns through the same mid-swing pose without moving the camera or altering closed geometry", () => {
  const { camera, use, press, door, active } = fixture("SINGLE_SWING_LEFT");
  try {
    const positions = door[0]!.geometry.getAttribute("position").array;
    const vertices = positions.slice();
    const eye = camera.position.clone();
    press();
    const motion = active()!;
    const handle = () => {
      const hold = motion.hold!(eye, 1)!;
      return hold.grip.at.clone().applyMatrix4(hold.frame.matrixWorld);
    };
    motion.step(.5, {}, 1);
    const half = handle();
    motion.step(.8, {}, 1);
    expect(handle().distanceTo(half)).toBeGreaterThan(.4);
    motion.step(.5, {}, 1);
    expect(handle()).toEqual(half);
    expect(positions).toEqual(vertices);
    expect(camera.position).toEqual(eye);
  } finally { use.dispose(); }
});

it.each([
  ["SLIDING_TO_LEFT", true], ["SLIDING_TO_RIGHT", true], ["DOUBLE_DOOR_SLIDING", true],
  ["DOUBLE_DOOR_SLIDING", false], ["FOLDING_TO_LEFT", false], ["FOLDING_TO_RIGHT", false],
  ["DOUBLE_DOOR_FOLDING", false], ["ROLLINGUP", false],
] as const)("clears the centre of %s and can target the empty opening (pocket %s)", (op, pocket) => {
  const { use, press, through, solids } = fixture(op, false, pocket);
  try {
    expect(solids.some(s => s.group === "closure" && s.mesh?.travel?.length)).toBe(true);
    expect(through()).toBeGreaterThan(-2);
    press();
    expect(through()).toBeCloseTo(-3);
    press();
    expect(through()).toBeGreaterThan(-2);
  } finally { use.dispose(); }
});

it.each([
  ["SLIDING_TO_LEFT", 2.85, 1.95], ["SLIDING_TO_RIGHT", 1.95, 2.85],
  ["SWING_FIXED_LEFT", 1.95, 2.85], ["SWING_FIXED_RIGHT", 2.85, 1.95],
] as const)("moves only the active glazed leaf of %s", (op, moving, fixed) => {
  const { use, press, hit, glass } = fixture(op);
  try {
    expect(hit(moving)).toMatchObject({ material: glass });
    expect(hit(fixed)).toMatchObject({ material: glass });
    press();
    expect(hit(moving)).toBeUndefined();
    expect(hit(fixed)).toMatchObject({ material: glass });
    press();
    expect(hit(moving)).toMatchObject({ material: glass });
  } finally { use.dispose(); }
});

it.each(["REVOLVING", "USERDEFINED", "NOTDEFINED"])("offers no use or motion on %s", operation => {
  const { use, press, active, solids } = fixture(operation);
  try {
    press();
    expect(active()).toBeUndefined();
    expect(use.pending).toBeUndefined();
    expect(solids.some(s => s.mesh?.travel)).toBe(false);
  } finally { use.dispose(); }
});

function twoDoors() {
  const m = twoLevels("walk-two");
  m.ok({
    type: "create_element", elementId: "wall", kind: "wall", levelId: "L1",
    size: { thicknessMm: 200, heightMm: 3000 }, values: { "architecture.wall_function": "CURTAIN" },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4800, y: 0 } },
  });
  for (const s of [1200, 3600]) {
    m.ok({ type: "create_hosted", elementId: `door-${s}`, kind: "opening", openingType: "door",
      hostId: "wall", mark: `D-${s}`, s, side: -1, size: { widthMm: 1000, heightMm: 2100 } });
  }
  return m.head;
}

it("forgets a removed door even if the id comes back, retaining an unchanged neighbour", () => {
  const model = twoDoors();
  const index = new UsableIndex();
  index.read(model.elements);
  const play = new PartPlay((id) => {
    const uses = index.usesOf(id);
    return uses.length ? { uses, values: {} } : null;
  }, () => index.ids());
  for (const id of ["door-1200", "door-3600"]) expect(play.use(id, "door", 1, "used")).toBe(true);
  const elements = { ...model.elements };
  delete elements["door-1200"];
  index.read(elements);
  play.modelChanged();
  expect(play.usedIds()).toEqual(["door-3600"]);
  index.read(model.elements);
  play.modelChanged();
  expect(play.stateOf("door-1200", "door")).toBe("Closed");
  expect(play.stateOf("door-3600", "door")).toBe("Open");
});

it("shares closed buffers but opens only the addressed instance", () => {
  const m = twoDoors();
  const shared = new DrawMeshes();
  const make = (id: string) => {
    const solids = elementSolids(m.elements[id]!, undefined, m);
    const solid = solids.find(s => s.mesh?.travel);
    if (!solid?.mesh?.travel) throw Error("missing hinge");
    const data = solid.mesh;
    const geometry = shared.body(data, () => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(data.positions, 3));
      g.setIndex(new THREE.BufferAttribute(data.indices, 1));
      return g;
    });
    return { geometry, outline: shared.outline(geometry, data), solids };
  };
  const left = make("door-1200"), right = make("door-3600");
  expect(left.geometry).toBe(right.geometry);
  expect(left.outline).toBe(right.outline);
  const original = left.geometry.getAttribute("position").array.slice();
  const scene = new THREE.Scene();
  const motion = walkMover("door")?.start?.({
    scene, elementId: "door-3600", colliders: new THREE.Group(), solids: right.solids,
    how: usablesOf(m.elements, "door-3600")[0]?.how, material: () => new THREE.MeshBasicMaterial(), meshes: () => [], take: () => [],
  });
  if (!motion) throw Error("missing mover");
  const hits = () => {
    scene.updateMatrixWorld(true);
    return new THREE.Raycaster(new THREE.Vector3(3.6, 1.6, 2), new THREE.Vector3(0, 0, -1)).intersectObjects(scene.children, true).length;
  };
  try {
    expect(hits()).toBeGreaterThan(0);
    motion.step(1, {}, 1);
    expect(hits()).toBe(0);
    expect(left.geometry.getAttribute("position").array).toEqual(original);
    motion.step(0, {}, 1);
    expect(hits()).toBeGreaterThan(0);
  } finally { motion.dispose(); }
  expect(scene.children).toHaveLength(0);
});

function storefrontBlocked(solids: readonly Solid[]) {
  const curtain = solids.map(s => {
    if (!s.mesh) throw Error("missing strip");
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(s.mesh.positions, 3));
    g.setIndex(new THREE.BufferAttribute(s.mesh.indices, 1));
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.position.set(...s.center);
    mesh.updateMatrixWorld(true);
    return mesh;
  });
  return (x: number, y: number) => new THREE.Raycaster(new THREE.Vector3(x, y, 2), new THREE.Vector3(0, 0, -1)).intersectObjects(curtain, false).length > 0;
}

it("cuts the storefront at each door's own base on a rising host", () => {
  const m = twoDoors();
  const wall = m.elements.wall;
  if (wall?.kind !== "wall") throw Error("missing host");
  const rising = { ...wall, bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 4800, baseMm: 600, topMm: 3600 }] };
  const view = { ...m, elements: { ...m.elements, wall: rising } };
  const blocked = storefrontBlocked(elementSolids(rising, undefined, view));
  // The heads stand at 2.25 and 2.55 m. Neither stands at the midpoint's 2.4 m.
  expect(blocked(1.2, 2.30)).toBe(true);
  expect(blocked(3.6, 2.50)).toBe(false);
  // The track follows the 1:8 slope. At x=3.6 the wall starts at 0.45 m,
  // while at x=3.2 there is still wall between the base and the door sill.
  expect(blocked(3.6, 0.40)).toBe(false);
  expect(blocked(3.2, 0.42)).toBe(true);
  expect(blocked(3.6, 0.60)).toBe(false);
  expect(blocked(4.4, 0.60)).toBe(true);
});

it("leaves the existing storefront solid at a future door, including on return to that phase", () => {
  const m = twoDoors();
  const wall = m.elements.wall, first = m.elements["door-1200"], later = m.elements["door-3600"];
  if (!wall || !first || !later) throw Error("missing storefront");
  const model = { ...m, elements: { ...m.elements,
    wall: { ...wall, phaseCreated: "phase-existing" },
    "door-1200": { ...first, phaseCreated: "phase-existing" },
    "door-3600": { ...later, phaseCreated: "phase-new" },
  } };
  for (const phaseId of ["phase-existing", "phase-new", "phase-existing"]) {
    const solids = modelSolids(model, undefined, undefined, liveStandingOf(model, { phaseId }));
    const blocked = storefrontBlocked(solids.filter(s => s.elementId === "wall"));
    expect(blocked(1.2, 1.6)).toBe(false);
    expect(blocked(3.6, 1.6)).toBe(phaseId === "phase-existing");
  }
});

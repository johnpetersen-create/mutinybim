import * as THREE from "three";
import { interactionHit } from "../src/collider-index";
import { ColliderSpatialIndex, GameWalkController, resolveGroundHeight, resolveHorizontalSlide } from "../src/game-walk";

const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

/** An n by n grid of 5 m rooms with doorways, its walls merged into one mesh as the viewer draws a storey. */
function storey(n: number): THREE.Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const wall = (x0: number, z0: number, x1: number, z1: number) => {
    const box = new THREE.BoxGeometry(x1 - x0, 3, z1 - z0).translate((x0 + x1) / 2, 1.5, (z0 + z1) / 2);
    const base = positions.length / 3;
    positions.push(...box.getAttribute("position").array);
    for (const i of box.getIndex()?.array ?? []) indices.push(base + i);
  };
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j < n; j++) {
      wall(i * 5 - 0.1, j * 5, i * 5 + 0.1, j * 5 + 3.8);
      wall(j * 5, i * 5 - 0.1, j * 5 + 3.8, i * 5 + 0.1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  return new THREE.Mesh(geometry, material);
}

function indexed(...objects: THREE.Object3D[]) {
  const root = new THREE.Group().add(...objects);
  const index = new ColliderSpatialIndex();
  index.rebuild([root]);
  return { root, index };
}

const trianglesOf = (objects: readonly THREE.Object3D[]) =>
  objects.reduce((n, o) => n + (o instanceof THREE.Mesh ? (o.geometry.getIndex()?.count ?? 0) / 3 : 0), 0);

/** Repeatable numbers from 0 to 1. */
function sequence(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

describe("walk colliders", () => {
  it("refreshes a rider's nearby colliders once after a remote model edit", () => {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.1), material);
    rail.position.set(8, 0.5, 0);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 1.65, 0);
    const walk = new GameWalkController();
    walk.start(camera, null, () => [rail]);
    try {
      walk.ride(0);
      expect(walk.collidersNear(8, 0, 1)).toContain(rail);
      expect(walk.collidersNear(2, 0, 1)).not.toContain(rail);
      const builds = walk.colliderBuild();
      rail.position.x = 2;
      walk.invalidateColliders();
      walk.step(1 / 60);
      expect(walk.collidersNear(2, 0, 1)).toContain(rail);
      expect(walk.collidersNear(8, 0, 1)).not.toContain(rail);
      expect(walk.colliderBuild()).toBe(builds + 1);
    } finally {
      walk.stop();
    }
  });

  it("reads as many triangles in a storey of 7,000 merged walls as in one of 60", () => {
    const near = (n: number) => trianglesOf(indexed(storey(n)).index.query(12, 12, 0.7));
    const small = near(5);
    expect(small).toBeGreaterThan(0);
    expect(near(60)).toBe(small);
    expect(small).toBeLessThan(400);
  });

  it("tests few triangles against a machine of thousands, hits just what the whole of it would, and still does once it moves", () => {
    const machine = new THREE.Mesh(new THREE.TorusKnotGeometry(1.2, 0.35, 160, 24), material);
    machine.position.set(1.5, 1.6, 1.5);
    const { index } = indexed(machine);
    const near = () => index.forRays(machine.position.x, machine.position.z, 2);
    const next = sequence(11);
    const same = () => {
      const ray = new THREE.Raycaster();
      for (let i = 0; i < 60; i++) {
        ray.set(new THREE.Vector3(next() - 0.5, next() - 0.5, next() - 0.5).multiplyScalar(8).add(machine.position), new THREE.Vector3());
        ray.ray.lookAt(new THREE.Vector3(next() - 0.5, next() - 0.5, next() - 0.5).add(machine.position));
        const [whole] = ray.intersectObject(machine);
        const read = near().filter((o) => { const g = o instanceof THREE.Mesh ? o.geometry : null; return g?.boundingBox && ray.ray.intersectsBox(g.boundingBox.clone().applyMatrix4(o.matrixWorld)); });
        expect(trianglesOf(read)).toBeLessThan(trianglesOf([machine]) / 3);
        const met = interactionHit(ray.intersectObjects(near(), false)[0]);
        expect(met?.distance ?? -1).toBeCloseTo(whole?.distance ?? -1, 5);
        // It is still that machine, and that triangle of it.
        expect(met?.object === whole?.object).toBe(true);
        expect(met?.faceIndex).toBe(whole?.faceIndex);
      }
    };
    expect(trianglesOf([machine])).toBe(7680);
    same();
    // Someone drives it off: it is tested where it is now.
    index.clear();
    index.setMovers([machine]);
    for (const x of [1.5, 9]) {
      machine.position.x = x;
      machine.rotation.y += 0.7;
      machine.updateMatrixWorld(true);
      same();
    }
    expect(near().every((o) => o.userData === machine.userData)).toBe(true);
    // Whoever asks what stands here, and not what a ray meets, gets the machine itself.
    expect(index.query(9, 1.5, 2)).toEqual([machine]);
  });

  it("tracks a mover's drawn triangles, layers and material after the first ray", () => {
    const geometry = new THREE.PlaneGeometry(2, 2, 10, 10);
    const mover = new THREE.Mesh(geometry, material);
    const index = new ColliderSpatialIndex();
    index.setMovers([mover]);
    const ray = new THREE.Raycaster(new THREE.Vector3(0.03, 0.07, 1), new THREE.Vector3(0, 0, -1));
    const check = (hit: boolean) => {
      expect(ray.intersectObject(mover, false).length > 0).toBe(hit);
      expect(ray.intersectObjects(index.forRays(0, 0, 1), false).length > 0).toBe(hit);
    };
    check(true);
    geometry.setDrawRange(0, 0);
    index.rebuild([]);
    check(false);
    geometry.setDrawRange(0, Infinity);
    check(true);
    mover.layers.set(1);
    check(false);
    mover.layers.set(0);
    mover.material = new THREE.MeshBasicMaterial({ side: THREE.BackSide });
    check(false);
    mover.material = material;
    mover.userData = { bodyId: "deck" };
    check(true);
    expect(index.forRays(0, 0, 1)[0]?.userData).toBe(mover.userData);
  });

  it("refreshes mover bounds and triangle indices after buffer edits", () => {
    const geometry = new THREE.PlaneGeometry(2, 2, 10, 10);
    const mover = new THREE.Mesh(geometry, material);
    const index = new ColliderSpatialIndex();
    index.setMovers([mover]);
    const ray = new THREE.Raycaster(new THREE.Vector3(0.03, 0.07, 1), new THREE.Vector3(0, 0, -1));
    const hit = () => ray.intersectObjects(index.forRays(ray.ray.origin.x, 0, 1), false)[0]?.distance;
    expect(hit()).toBeCloseTo(1);
    geometry.translate(3, 0, 0);
    ray.ray.origin.x += 3;
    expect(hit()).toBeCloseTo(1);
    const indices = geometry.getIndex()!;
    const original = indices.clone();
    indices.array.fill(0);
    indices.needsUpdate = true;
    expect(hit()).toBeUndefined();
    geometry.setIndex(original);
    expect(hit()).toBeCloseTo(1);
  });

  it.each([true, false])("maps a split hit to the original wall triangle (indexed %s)", (useIndex) => {
    const walls = storey(5);
    if (!useIndex) walls.geometry = walls.geometry.toNonIndexed();
    // Drop the first box to keep face indices relative to the full batch, even with a draw range.
    walls.geometry.setDrawRange(36, Infinity);
    const { index } = indexed(walls);
    const eye = new THREE.Vector3(15.8, 1.65, 16.2);
    const ray = new THREE.Raycaster(eye, new THREE.Vector3(-1, 0, 0), 0, 1);
    const expected = ray.intersectObject(walls, false)[0];
    const raw = ray.intersectObjects(index.query(eye.x, eye.z, 1), false)[0];
    if (!expected || !raw) throw new Error("missing test wall");
    const proxy = raw.object;
    const localFace = raw.faceIndex;
    expect(proxy === walls).toBe(false);
    expect(localFace).not.toBe(expected.faceIndex);
    const pick = interactionHit(raw);
    expect(pick?.object === walls).toBe(true);
    expect(pick?.faceIndex).toBe(expected.faceIndex);
    expect(interactionHit(pick)).toBe(pick);
    expect(raw.object === proxy).toBe(true);
    expect(raw.faceIndex).toBe(localFace);
    const camera = new THREE.PerspectiveCamera();
    camera.position.copy(eye);
    const walk = new GameWalkController();
    walk.start(camera, null, () => [walls]);
    try {
      const touch = walk.reachHit(new THREE.Vector3(15.1, 1.65, 16.2));
      expect(touch?.object === walls).toBe(true);
      expect(touch?.faceIndex).toBe(expected.faceIndex);
    } finally { walk.stop(); }
  });

  it("keeps an ordinary hit intact and maps no missing hit", () => {
    const panel = new THREE.Mesh(new THREE.BoxGeometry(2, 2, .1), material);
    const { index } = indexed(panel);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, .5, 1), new THREE.Vector3(0, 0, -1));
    const raw = ray.intersectObjects(index.query(0, 1, 2), false)[0];
    expect(raw?.object === panel).toBe(true);
    expect(interactionHit(raw)).toBe(raw);
    expect(interactionHit(undefined)).toBeUndefined();
  });

  it("hits exactly what the whole model would, at every angle", () => {
    const turned = storey(6);
    turned.position.set(40, 0, -7);
    turned.rotation.y = 0.6;
    const boxes = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, 40);
    const next = sequence(11);
    for (let i = 0; i < boxes.count; i++) {
      boxes.setMatrixAt(i, new THREE.Matrix4().makeRotationY(next() * 6).setPosition(next() * 30, next() * 2, next() * 30));
    }
    const { root, index } = indexed(storey(6), turned, boxes);
    const whole = new THREE.Raycaster();
    const local = new THREE.Raycaster();
    let hits = 0;
    for (let i = 0; i < 400; i++) {
      const from = new THREE.Vector3(next() * 60 - 5, 0.2 + next() * 2.5, next() * 50 - 15);
      const angle = next() * Math.PI * 2;
      const direction = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
      whole.set(from, direction);
      local.set(from, direction);
      whole.far = local.far = 1.5;
      const expected = whole.intersectObject(root, true)[0];
      const actual = local.intersectObjects(index.query(from.x, from.z, 1.5), false)[0];
      expect(actual?.distance ?? null).toEqual(expected ? expect.closeTo(expected.distance, 6) : null);
      if (expected) hits++;
    }
    expect(hits).toBeGreaterThan(50);
  });

  it("offers each nearby instance once, not the whole batch once per neighbour", () => {
    const boxes = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, 500);
    for (let i = 0; i < boxes.count; i++) boxes.setMatrixAt(i, new THREE.Matrix4().setPosition(i * 1.5, 0.5, 0));
    const { index } = indexed(boxes);
    expect(index.size()).toBe(500);
    const near = index.query(30, 0, 2);
    expect(near).toHaveLength(3);
    expect(trianglesOf(near)).toBe(36);
    expect(near).not.toContain(boxes);
  });

  it("slides along a turned instance instead of the way it was before it turned", () => {
    const wall = new THREE.InstancedMesh(new THREE.BoxGeometry(20, 3, 0.2), material, 1);
    wall.setMatrixAt(0, new THREE.Matrix4().makeRotationY(Math.PI / 4).setPosition(0, 1.5, 0));
    const { root, index } = indexed(wall);
    // Walk along -z into a wall that runs from (-x, +z) to (+x, -z). The slide must follow it.
    const moved = resolveHorizontalSlide(new THREE.Vector3(0, 1.65, 0.6), new THREE.Vector3(0, 0, -0.5), [root], 0.32, index);
    expect(moved.x).toBeGreaterThan(0.1);
    expect(moved.x + moved.z).toBeCloseTo(0, 1);
    const unindexed = resolveHorizontalSlide(new THREE.Vector3(0, 1.65, 0.6), new THREE.Vector3(0, 0, -0.5), [root], 0.32);
    expect(unindexed.distanceTo(moved)).toBeLessThan(1e-6);
  });

  it("holds a walker up on a slab wider than the index used to accept", () => {
    const slab = new THREE.Mesh(new THREE.BoxGeometry(400, 0.2, 400), material);
    slab.position.y = -0.1;
    const { root, index } = indexed(slab);
    expect(index.size()).toBe(1);
    expect(resolveGroundHeight(new THREE.Vector3(150, 1.65, 150), 0, [root], 0.45, index)).toBeCloseTo(0, 6);
  });

  it("keeps each material's own triangles, and leaves hidden and unpickable objects out", () => {
    const walls = storey(4);
    const count = walls.geometry.getIndex()?.count ?? 0;
    walls.geometry.addGroup(0, count / 2, 0);
    walls.geometry.addGroup(count / 2, count / 2, 1);
    const twoFinishes = new THREE.Mesh(walls.geometry, [material, new THREE.MeshBasicMaterial()]);
    const hidden = storey(4);
    hidden.visible = false;
    const label = storey(4);
    label.userData.nonPickable = true;
    const { index } = indexed(twoFinishes, hidden, label);
    expect(index.size()).toBe(1);
    expect(trianglesOf(index.query(10, 10, 100))).toBe(count / 3);
  });

  it("walks a 7,000 wall storey within a frame's budget", () => {
    const n = 60;
    const floor = new THREE.Mesh(new THREE.BoxGeometry(n * 5 + 10, 0.2, n * 5 + 10), material);
    floor.position.set(n * 2.5, -0.1, n * 2.5);
    const root = new THREE.Group().add(storey(n), floor);
    const camera = new THREE.PerspectiveCamera();
    // Follow the aligned doorways between x=153.8 and x=154.9 so all three runs keep moving.
    camera.position.set(154.35, 1.65, 152);
    const walk = new GameWalkController();
    walk.start(camera, null, () => [root]);
    const time = () => {
      const startZ = camera.position.z;
      const from = performance.now();
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW" }));
      for (let i = 0; i < 100; i++) walk.step(1 / 60);
      const frameMs = (performance.now() - from) / 100;
      expect(startZ - camera.position.z).toBeGreaterThan(4);
      return frameMs;
    };
    // The best of three passes a busy machine. One mesh per storey took over 60 ms a frame.
    expect(Math.min(time(), time(), time())).toBeLessThan(4);
    walk.stop();
  });
});

it("identifies the specific wall control reached in an instanced batch without reaching through walls", () => {
  const switches = new THREE.InstancedMesh(new THREE.BoxGeometry(.12, .12, .04), material, 2);
  switches.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-.4, 1.65, -1));
  switches.setMatrixAt(1, new THREE.Matrix4().makeTranslation(.4, 1.65, -1));
  const wall = new THREE.Mesh(new THREE.BoxGeometry(3, 3, .06), material);
  wall.position.set(0, 1.5, -.5);
  wall.visible = false;
  const walk = new GameWalkController();
  const eye = new THREE.PerspectiveCamera();
  eye.position.y = 1.65;
  walk.start(eye, null, () => [switches, wall]);
  try {
    const point = new THREE.Vector3(.4, 1.65, -1);
    const second = walk.reachHit(point);
    expect(second?.object === switches).toBe(true);
    expect(second?.instanceId).toBe(1);
    expect(walk.reachHit(new THREE.Vector3(-.4, 1.65, -1))?.instanceId).toBe(0);
    wall.visible = true;
    walk.invalidateColliders();
    expect(walk.reachHit(point)?.object === wall).toBe(true);
  } finally { walk.stop(); }
});

it("points only at surfaces the view keeps without changing what a hand can reach", () => {
  const walls = [1.5, 5, 20].map((depth) => {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(6, 3, .2), material);
    wall.position.set(0, 1.5, -depth);
    return wall;
  });
  const walk = new GameWalkController();
  const eye = new THREE.PerspectiveCamera();
  eye.position.y = 1.65;
  walk.start(eye, null, () => walls);
  const ahead = new THREE.Vector3(0, 0, -1);
  const point = (planes: THREE.Plane[], near = eye.near) => walk.firstHit(ahead, 30, { near, planes })?.distance;
  const beyond = (depth: number) => new THREE.Plane(new THREE.Vector3(0, 0, -1), -depth);
  try {
    expect(point([])).toBeCloseTo(1.4);
    expect(point([], 2)).toBeCloseTo(4.9);
    expect(point([beyond(2)])).toBeCloseTo(4.9);
    expect(point([beyond(10)])).toBeCloseTo(19.9);
    expect(point([beyond(22)])).toBeUndefined();
    expect(walk.reachHit(new THREE.Vector3(0, 1.65, -2))?.distance).toBeCloseTo(1.4);
  } finally { walk.stop(); }
});

it("finds the nearest surface along a long view, across the stretches it is tested in", () => {
  const box = new THREE.BoxGeometry(6, 3, .2);
  const hall = [8, 15.95, 40, 120].map((z) => {
    const wall = new THREE.Mesh(box, material);
    wall.position.set(0, 1.5, -z);
    return wall;
  });
  const walk = new GameWalkController();
  const eye = new THREE.PerspectiveCamera();
  eye.position.y = 1.65;
  walk.start(eye, null, () => hall);
  const ahead = new THREE.Vector3(0, 0, -5);
  const far = () => walk.firstHit(ahead, 100)?.distance;
  try {
    for (const [i, metres] of [7.9, 15.85, 39.9].entries()) {
      expect(far()).toBeCloseTo(metres);
      hall[i]!.visible = false;
    }
    expect(far()).toBeUndefined();
    expect(walk.firstHit(ahead, 200)?.distance).toBeCloseTo(119.9);
    expect(walk.firstHit(new THREE.Vector3(0, 1, 0), 200)).toBeUndefined();
  } finally { walk.stop(); }
});

import * as THREE from "three";
import { colliderSource, interactionHit } from "../src/collider-index";
import { hideStretches } from "../src/hide-triangles";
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

  it("returns to the floor five times without reading the distant triangles again", () => {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(100, 100, 240, 240).rotateX(-Math.PI / 2), material);
    floor.geometry.computeBoundingBox();
    const positions = floor.geometry.getAttribute("position") as THREE.BufferAttribute;
    const read = jest.spyOn(positions, "getX");
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 1.65, 0);
    const walk = new GameWalkController();
    const cycle = () => {
      read.mockClear();
      walk.start(camera, null, () => [floor]);
      expect(walk.standingAt()?.y).toBeCloseTo(0);
      walk.stop();
      return read.mock.calls.length;
    };
    const cold = cycle();
    for (let i = 0; i < 5; i++) expect(cycle()).toBeLessThan(cold / 2);
  });

  it("updates cached floor regions when the link moves, the buffers change or a group is redrawn", () => {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(90, 90, 96, 96).rotateX(-Math.PI / 2), [material]);
    const { geometry } = floor;
    const index = geometry.getIndex();
    if (!index) throw new Error("Expected indexed floor");
    geometry.addGroup(0, index.count, 0);
    const { root, index: spatial } = indexed(floor);
    const probe = (x: number, z: number) => {
      spatial.rebuild([root]);
      const ray = new THREE.Raycaster(new THREE.Vector3(x + 0.025, 2, z + 0.02), new THREE.Vector3(0, -1, 0));
      return ray.intersectObjects(spatial.forRays(x, z, 0.1), false)[0];
    };
    expect(probe(0, 0)).toBeDefined();
    floor.position.x = 120;
    expect(probe(120, 0)).toBeDefined();
    const group = geometry.groups[0];
    if (!group) throw new Error("Expected a drawing group");
    group.count = index.count / 2;
    expect(probe(120, 30)).toBeUndefined();
    group.start = index.count / 2;
    expect(probe(120, 30)).toBeDefined();
    geometry.setDrawRange(0, index.count / 2);
    expect(probe(120, 30)).toBeUndefined();
    geometry.setDrawRange(0, Infinity);
    const positions = geometry.getAttribute("position");
    for (let i = 0; i < positions.count; i++) positions.setZ(i, -positions.getZ(i));
    positions.needsUpdate = true;
    expect(probe(120, -30)).toBeDefined();
    index.array.copyWithin(index.count / 2, 0, index.count / 2);
    index.needsUpdate = true;
    expect(probe(120, -30)).toBeUndefined();
    expect(probe(120, 30)).toBeDefined();
    floor.material[0] = new THREE.MeshBasicMaterial({ side: THREE.FrontSide });
    expect(probe(120, 30)).toBeUndefined();
  });

  it("refreshes precomputed floor bounds edited before the first Walk query", () => {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(10, 10).rotateX(-Math.PI / 2), material);
    const { geometry } = floor;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const position = geometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) position.setX(i, position.getX(i) + 30);
    position.needsUpdate = true;

    const { root, index } = indexed(floor);
    const ray = new THREE.Raycaster(new THREE.Vector3(30, 2, 0.125), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObjects(index.forRays(30, 0, 0.5), false)[0]?.object).toBe(floor);
    expect(index.forRays(0, 0, 0.5)).toEqual([]);

    // Neither a second index nor an index-only revision needs another position scan.
    const { boundingBox, boundingSphere } = geometry;
    if (!boundingBox || !boundingSphere || !geometry.index) throw new Error("Expected bounded indexed floor");
    const scan = jest.spyOn(boundingBox, "setFromArray");
    const compute = jest.spyOn(geometry, "computeBoundingBox");
    new ColliderSpatialIndex().rebuild([root]);
    geometry.index.needsUpdate = true;
    index.rebuild([root]);
    expect(scan).not.toHaveBeenCalled();
    expect(compute).not.toHaveBeenCalled();
    expect(geometry.boundingSphere).toBe(boundingSphere);
  });

  it.each([1, 96])("finds a floor outside its previous bounds after its positions change (%i subdivisions)", (n) => {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(10, 10, n, n).rotateX(-Math.PI / 2), material);
    const { root, index } = indexed(floor);
    const hit = (x: number) => {
      const ray = new THREE.Raycaster(new THREE.Vector3(x, 2, 0.125), new THREE.Vector3(0, -1, 0));
      return interactionHit(ray.intersectObjects(index.forRays(x, 0, 0.5), false)[0])?.object;
    };
    expect(hit(0)).toBe(floor);
    const position = floor.geometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) position.setX(i, position.getX(i) + 30);
    position.needsUpdate = true;
    index.rebuild([root]);
    expect(hit(30)).toBe(floor);
    expect(hit(0)).toBeUndefined();

    const replacement = position.clone();
    for (let i = 0; i < replacement.count; i++) replacement.setX(i, replacement.getX(i) - 60);
    floor.geometry.setAttribute("position", replacement);
    index.rebuild([root]);
    expect(hit(-30)).toBe(floor);
    expect(hit(30)).toBeUndefined();
  });

  it("reads as many triangles in a storey of 7,000 merged walls as in one of 60", () => {
    const near = (n: number) => trianglesOf(indexed(storey(n)).index.query(12, 12, 0.7));
    const small = near(5);
    expect(small).toBeGreaterThan(0);
    expect(near(60)).toBe(small);
    expect(small).toBeLessThan(400);
  });

  it("opens only nearby detail for the first footstep inside one dense plan cell", () => {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(4, 4, 100, 100).rotateX(-Math.PI / 2).translate(2, 0, 2), material);
    const { index } = indexed(floor);
    const ray = new THREE.Raycaster(new THREE.Vector3(2.01, 2, 2.02), new THREE.Vector3(0, -1, 0));
    const near = index.forRays(ray.ray.origin.x, ray.ray.origin.z, 0.1);
    expect(trianglesOf(near)).toBeLessThan(trianglesOf([floor]) / 10);
    const hit = interactionHit(ray.intersectObjects(near, false)[0]);
    expect(hit?.object).toBe(floor);
    expect(hit?.faceIndex).toBe(ray.intersectObject(floor)[0]?.faceIndex);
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
    root.children.forEach((child, i) => { child.userData.elementId = `drawn-${i}`; });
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
      // What was drawn there can be told without making anything to aim at.
      const as = (list: readonly ReturnType<typeof colliderSource>[]) => [...new Set(list.map(({ object, piece }) => `${object.userData.elementId}:${piece ?? ""}`))].sort();
      expect(as(index.drawnNear(from.x, from.z, 1.5))).toEqual(as(index.query(from.x, from.z, 1.5).map(colliderSource)));
    }
    expect(hits).toBeGreaterThan(50);
  });

  it("starts without reading any triangle, and still holds up and stops whoever gets anywhere first", () => {
    // Every storey stands 100 m from the last, on a floor of 5,000 triangles.
    const storeys = [0, 1, 2, 3].map((i) => {
      const walls = storey(12), floor = new THREE.Mesh(new THREE.PlaneGeometry(70, 70, 50, 50).rotateX(-Math.PI / 2).translate(30, 0, 30), material);
      for (const mesh of [walls, floor]) mesh.position.x = i * 100;
      return [walls, floor] as const;
    });
    const meshes = storeys.flat();
    for (const { geometry } of meshes) geometry.computeBoundingBox();
    const read = meshes.map(({ geometry }) => jest.spyOn(geometry.getAttribute("position") as THREE.BufferAttribute, "getX"));
    const reads = () => storeys.map((_, i) => (read[2 * i]?.mock.calls.length ?? 0) + (read[2 * i + 1]?.mock.calls.length ?? 0));
    const { index } = indexed(...meshes);
    expect(reads()).toEqual([0, 0, 0, 0]);

    // Someone put down in the third storey, which nobody has read ahead.
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(202.5, 1.65, 2.5);
    camera.lookAt(202.5, 1.65, -10);
    const walk = new GameWalkController();
    walk.start(camera, null, () => meshes);
    try {
      expect(walk.standingAt()?.y).toBeCloseTo(0);
      expect(reads().map((n) => n > 0)).toEqual([false, false, true, false]);
      // The wall in front of them, from z -0.1 to 0.1 between x 200 and 203.8.
      expect(walk.walkTo(202.5, -3)).toBe(false);
      expect(camera.position.z).toBeGreaterThan(0.1);
      // And a jump to another storey lands on its floor.
      walk.standAt({ x: 302.5, y: 0, z: 2.5 }, 0);
      expect(walk.standingAt()?.y).toBeCloseTo(0);
      expect(walk.walkTo(302.5, -3)).toBe(false);
      expect(reads().map((n) => n > 0)).toEqual([false, false, true, true]);
    } finally {
      walk.stop();
    }
    expect(index.size()).toBe(meshes.length);
  });

  it("reads the rest ahead, nearest first and only while there is time, and hits the same after it", () => {
    const meshes = [300, 0, 200, 100].map((x) => {
      const mesh = storey(12);
      mesh.position.x = x;
      return mesh;
    });
    const read: number[] = [];
    for (const mesh of meshes) {
      const position = mesh.geometry.getAttribute("position") as THREE.BufferAttribute, getX = position.getX.bind(position);
      mesh.geometry.computeBoundingBox();
      jest.spyOn(position, "getX").mockImplementation((i) => {
        if (read.at(-1) !== mesh.position.x) read.push(mesh.position.x);
        return getX(i);
      });
    }
    const { root, index } = indexed(...meshes);
    let turns = 0;
    const some = (n: number) => { let left = n; return () => left-- > 0; };
    expect(index.openNearest(130, 30, () => false)).toBe(false);
    expect(read).toEqual([]);
    while (!index.openNearest(130, 30, some(1))) turns++;
    expect(read).toEqual([100, 200, 0, 300]);
    // A storey is several turns' work, never one.
    expect(turns).toBeGreaterThan(2 * meshes.length);
    const local = new THREE.Raycaster(), whole = new THREE.Raycaster();
    const next = sequence(5);
    let hits = 0;
    for (let i = 0; i < 200; i++) {
      const from = new THREE.Vector3(next() * 360, 1, next() * 60), angle = next() * 7;
      for (const ray of [local, whole]) {
        ray.set(from, new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle)));
        ray.far = 2;
      }
      const expected = whole.intersectObject(root, true)[0], actual = local.intersectObjects(index.query(from.x, from.z, 2), false)[0];
      expect(actual?.distance ?? null).toEqual(expected ? expect.closeTo(expected.distance, 6) : null);
      if (expected) hits++;
    }
    expect(hits).toBeGreaterThan(30);
  });

  it("keeps a wall that was out of the picture while it was read, wherever it stands", () => {
    const mesh = storey(20), { index } = indexed(mesh), held = mesh.geometry.getIndex();
    if (!held) throw new Error("A storey has an index");
    const all = held.array.slice();
    // A wall far from the walker, as someone else opens it, and two more out one over the other.
    const far = 12 * (all.length / 36 - 5);
    const ways = [[far, 12], [24, 12], [24, 24]].map(([first = 0, count = 0]) => hideStretches(held, [{ first, count }], 3));
    const out = held.array.slice(), { version } = held;
    index.openNearest(0, 0, () => true);
    // Nothing of that shows.
    expect([held.array, held.version]).toEqual([out, version]);
    for (const show of ways.reverse()) show?.();
    expect(held.array).toEqual(all);
    const position = mesh.geometry.getAttribute("position"), at = new THREE.Vector3(), ray = new THREE.Raycaster();
    for (const triangle of [far, 24, 36]) {
      const corners = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(position, all[3 * triangle + k] ?? 0));
      for (const corner of corners) at.addScaledVector(corner, 1 / 3);
      const [a, b, c] = corners as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
      const way = new THREE.Triangle(a, b, c).getNormal(new THREE.Vector3());
      ray.set(at.clone().addScaledVector(way, 0.05), way.negate());
      ray.far = 0.1;
      expect(interactionHit(ray.intersectObjects(index.query(at.x, at.z, 1), false)[0])).toMatchObject({ object: mesh, faceIndex: triangle });
      at.set(0, 0, 0);
    }
  });

  it("goes on from where the walker is now, and skips what they reached themselves", () => {
    const opened: number[] = [];
    // 300 round posts of more triangles than are read at once, 5 m apart and in no order.
    const posts = Array.from({ length: 300 }, (_, i) => {
      const at = (i * 7) % 300, post = new THREE.Mesh(new THREE.CylinderGeometry(.1, .1, 1, 64), material);
      post.position.x = at * 5;
      post.geometry.computeBoundingBox();
      const position = post.geometry.getAttribute("position") as THREE.BufferAttribute, getX = position.getX.bind(position);
      jest.spyOn(position, "getX").mockImplementation((v) => {
        if (opened.at(-1) !== at) opened.push(at);
        return getX(v);
      });
      return post;
    });
    const { index } = indexed(...posts);
    const read = (n: number, x: number) => {
      opened.length = 0;
      while (new Set(opened).size < n && !index.openNearest(x, 0, once())) { /* one at a time */ }
      return [...new Set(opened)];
    };
    const once = () => { let left = 1; return () => left-- > 0; };
    expect(read(4, 1)).toEqual([0, 1, 2, 3]);
    index.query(1000, 0, 1);
    // Beside post 200, which they reached themselves.
    expect(read(4, 1001)).toEqual([201, 199, 202, 198]);
    opened.length = 0;
    while (!index.openNearest(1001, 0, once())) { /* the rest */ }
    // Everything once: 300 posts, less the nine that were open and the one begun.
    expect(new Set(opened).size).toBeGreaterThanOrEqual(300 - 10);
    opened.length = 0;
    expect(index.openNearest(0, 0, () => true)).toBe(true);
    expect(opened).toEqual([]);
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

  it.each([false, true])("walks on drawn groups of a small floor while another finish is missing (instanced: %s)", (instanced) => {
    const geometry = new THREE.PlaneGeometry(4, 4, 2, 1).rotateX(-Math.PI / 2);
    geometry.addGroup(0, 6, 1);
    geometry.addGroup(6, 6, 0);
    const finishes = [material];
    const floor = instanced ? new THREE.InstancedMesh(geometry, finishes, 1) : new THREE.Mesh(geometry, finishes);
    const { index, root } = indexed(floor);
    const ray = new THREE.Raycaster(new THREE.Vector3(1, 2, 0.5), new THREE.Vector3(0, -1, 0));
    const at = (x: number) => {
      ray.ray.origin.x = x;
      return interactionHit(ray.intersectObjects(index.forRays(x, 0.5, 0.1), false)[0]);
    };
    const drawn = at(1);
    expect(drawn?.object).toBe(floor);
    expect(drawn?.instanceId).toBe(instanced ? 0 : undefined);
    expect(drawn?.faceIndex).toBeGreaterThanOrEqual(2);
    expect(at(-1)).toBeUndefined();
    expect(geometry.groups).toHaveLength(2);
    finishes.push(material);
    index.rebuild([root]);
    expect(at(-1)?.object).toBe(floor);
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

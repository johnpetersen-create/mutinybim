/** @mutinybim-bare-kernel The controller on made-up grates, springs and posts. */
import * as THREE from "three";
import { ColliderSpatialIndex, DEFAULT_GAME_WALK_CONFIG, GameWalkController } from "../src/game-walk";
import { standsAcross, supportAcross } from "../src/footing";

const { eyeHeightM } = DEFAULT_GAME_WALK_CONFIG;
/** How high the grate, bed or post stands over the floor below it. */
const HIGH = 0.95;
const RATES = [60, 10, 4] as const;
const material = new THREE.MeshBasicMaterial();

function box(width: number, height: number, depth: number, x: number, top: number, z: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
  mesh.position.set(x, top - height / 2, z);
  return mesh;
}
const below = box(60, 0.2, 60, 0, 0, 0);

/** Bars this far apart from middle to middle, turned so the walker, who goes toward -z, meets them at `deg`: 0 is square on, 90 along them. */
function bars(apart: number, wide: number, deg: number): THREE.Object3D {
  const group = new THREE.Group();
  // Off the walker's line, so nobody walks the length of one bar.
  for (let z = -6; z <= 6; z += apart) group.add(box(12, 0.04, wide, 0, HIGH, z + apart / 2));
  group.rotation.y = THREE.MathUtils.degToRad(deg);
  return group;
}

/** Trampolines side by side: mats, the springs round them, and the rails those hook on to. */
function beds(): THREE.Object3D {
  const group = new THREE.Group();
  const spring = new THREE.CylinderGeometry(0.012, 0.012, 0.13, 10);
  for (const z of [-1.3, -3.9]) {
    group.add(box(1.9, 0.02, 1.9, 0, HIGH, z));
    for (const s of [-1, 1]) {
      group.add(box(2.6, 0.05, 0.3, 0, HIGH, z + s * 1.3), box(0.3, 0.05, 2.6, s * 1.3, HIGH, z));
      for (let i = 0; i < 12; i++) {
        const at = -0.825 + i * 0.15;
        const [across, along] = [new THREE.Mesh(spring, material), new THREE.Mesh(spring, material)];
        across.rotation.x = Math.PI / 2;
        across.position.set(at, HIGH - 0.014, z + s * 1.045);
        along.rotation.z = Math.PI / 2;
        along.position.set(s * 1.045, HIGH - 0.014, z + at);
        group.add(across, along);
      }
    }
  }
  return group;
}

/** Walk from here with these keys down, looking `deg` to the left of -z. */
function walk(scene: readonly THREE.Object3D[], from: { x: number; z: number; feet?: number }, keys: readonly string[], seconds: number, fps: number, deg = 0) {
  const camera = new THREE.PerspectiveCamera(60);
  camera.position.set(from.x, (from.feet ?? HIGH) + eyeHeightM, from.z);
  camera.rotation.y = THREE.MathUtils.degToRad(deg);
  const controller = new GameWalkController();
  controller.start(camera, null, () => [below, ...scene]);
  let lowest = Infinity;
  try {
    for (const code of keys) window.dispatchEvent(new KeyboardEvent("keydown", { code }));
    for (let i = 0; i < Math.round(seconds * fps); i++) {
      controller.step(1 / fps);
      lowest = Math.min(lowest, controller.pose()?.y ?? NaN);
    }
    const feet = controller.pose()?.y ?? NaN;
    return { far: Math.hypot(camera.position.x - from.x, camera.position.z - from.z), feet, lowest };
  } finally {
    for (const code of keys) window.dispatchEvent(new KeyboardEvent("keyup", { code }));
    controller.stop();
  }
}

describe.each(RATES)("at %i frames a second", (fps) => {
  const plain = walk([box(60, 0.04, 60, 0, HIGH, 0)], { x: 0, z: 4 }, ["KeyW"], 1.5, fps).far;

  it.each([[30, 5], [60, 5], [150, 30]])("walks over bars %i mm apart, whichever way they run", (apart, wide) => {
    for (const deg of [0, 45, 90]) for (const keys of [["KeyW"], ["KeyS"]]) {
      const { far, lowest } = walk([bars(apart / 1000, wide / 1000, deg)], { x: 0, z: keys[0] === "KeyW" ? 4 : -4 }, keys, 1.5, fps);
      expect([deg, keys[0], Math.abs(far - plain) < 0.05 * plain]).toEqual([deg, keys[0], true]);
      expect(lowest).toBeGreaterThan(HIGH - 0.01);
    }
  });

  it("walks over the springs of a trampoline, on them or between them", () => {
    const level = walk([box(60, 0.04, 60, 0, HIGH, 0)], { x: 0, z: 0 }, ["KeyW"], 1, fps).far;
    expect(level).toBeGreaterThan(3);
    // Not through a corner of the mat, where a bed has no springs and people stop at the hole.
    for (const x of [-0.6, -0.55, -0.5, 0, 0.025, 0.05, 0.075]) for (const deg of [0, x < 0 ? -10 : 10]) {
      const { far, lowest } = walk([beds()], { x, z: -0.2 }, ["KeyW"], 1, fps, deg);
      expect([x, deg, Math.abs(far - level) < 0.05 * level]).toEqual([x, deg, true]);
      expect(lowest).toBeGreaterThan(HIGH - 0.06);
    }
  });

  it("lands on the same grate after jumping in place, but not over a wide gap", () => {
    const jump = (gap: number) => {
      const decks = [-1, 1].map((sign) => box(4, 0.1, 2, 0, HIGH, sign * (1 + gap / 2)));
      return walk(decks, { x: 0, z: 0 }, ["Space"], 2, fps);
    };
    expect(jump(0.1).feet).toBeCloseTo(HIGH, 3);
    expect(jump(0.14).feet).toBeCloseTo(0, 3);
  });

  it("comes off a post too small to walk on", () => {
    for (const key of ["KeyW", "KeyA", "KeyS", "KeyD"]) expect(walk([box(0.06, HIGH, 0.06, 0, HIGH, 0)], { x: 0, z: 0 }, [key], 1.5, fps).feet).toBeCloseTo(0, 2);
  });

  it("keeps a walker on a narrow beam when two keys take them toward its side", () => {
    const beam = box(0.06, 0.1, 8, 0, HIGH, 0);
    // W and S lead along the beam. None of the four diagonals do.
    expect(walk([beam], { x: 0, z: 0 }, ["KeyW"], 0.5, fps).far).toBeGreaterThan(1);
    expect(walk([beam], { x: 0, z: 0 }, ["KeyW", "KeyD"], 1, fps).lowest).toBeCloseTo(HIGH, 2);
  });

  it("walks along a narrow beam and doesn't step off its side", () => {
    const beam = box(0.08, 0.1, 8, 0, HIGH, 0);
    expect(walk([beam], { x: 0, z: 3 }, ["KeyW"], 0.8, fps).far).toBeGreaterThan(2);
    expect(walk([beam], { x: 0, z: 0 }, ["KeyD"], 1, fps).feet).toBeCloseTo(HIGH, 2);
  });
});

it("never holds anyone where no key moves them", () => {
  const scenes = { beds: [beds()], wide: [bars(0.3, 0.05, 30)], posts: [box(0.05, HIGH, 0.05, 0, HIGH, -1), box(0.05, HIGH, 0.05, 0.11, HIGH, -1), box(0.3, HIGH, 0.04, 0.1, HIGH, -1.12)] };
  for (const [name, scene] of Object.entries(scenes)) {
    for (let x = -0.3; x <= 0.31; x += 0.06) for (let z = -1.6; z <= -0.1; z += 0.07) {
      const moved = ["KeyW", "KeyA", "KeyS", "KeyD"].some((key) => {
        const { far, feet } = walk(scene, { x, z }, [key], 0.4, 30);
        return far > 0.03 || feet < HIGH - 0.3;
      });
      expect([name, x, z, moved]).toEqual([name, x, z, true]);
    }
  }
});

it("stands where a rail and two springs are round the foot, though no two are on opposite sides", () => {
  const group = beds();
  group.updateMatrixWorld(true);
  // Every place from the rail to the mat, half way between two springs.
  for (let z = -0.155; z > -0.345; z -= 0.005) expect([z, standsAcross(group.children, -0.6, z, 0.135, HIGH - 0.1, HIGH + 0.1)]).toEqual([z, true]);
  // Two edges further apart than that hold nobody, whatever their shape.
  const gap = [box(4, 0.1, 2, 0, HIGH, -1.07), box(4, 0.1, 2, 0, HIGH, 1.07)];
  for (const mesh of gap) mesh.updateMatrixWorld(true);
  for (const z of [0, 0.02, 0.05]) expect(standsAcross(gap, 0, z, 0.135, HIGH - 0.1, HIGH + 0.1)).toBe(false);
});

it.each(["plain", "indexed", "split"])("uses only the bar faces a downward ray meets on a %s mesh", (kind) => {
  // Two upward-facing strips, 130 mm wide with 110 mm between them.
  const strip = (a: number, b: number) => [-1, 0, a, -1, 0, b, 1, 0, b, -1, 0, a, 1, 0, b, 1, 0, a];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([...strip(-0.185, -0.055), ...strip(0.055, 0.185)], 3));
  // A larger index takes the chunked path. Only the first four triangles are drawn.
  if (kind !== "plain") geometry.setIndex(Array.from({ length: kind === "split" ? 300 : 12 }, (_, i) => i % 12));
  const back = new THREE.MeshBasicMaterial({ side: THREE.BackSide });
  const mesh = new THREE.Mesh(geometry, [material, back]);
  const index = new ColliderSpatialIndex();
  const check = (left: number, right: number | null, hits: boolean[], count = 12) => {
    geometry.setDrawRange(0, count);
    geometry.clearGroups();
    geometry.addGroup(0, 6, left);
    if (right !== null) geometry.addGroup(6, 6, right);
    index.rebuild([mesh]);
    const hit = (z: number) => new THREE.Raycaster(new THREE.Vector3(0.1, 1, z), new THREE.Vector3(0, -1, 0)).intersectObject(mesh, false).length > 0;
    expect([-0.12, 0.12].map(hit)).toEqual(hits);
    const targets = index.query(0, 0, 0.135);
    expect(supportAcross(targets, 0, 0, 0.135, -0.01, 0.01)).toBe(hits.every(Boolean) ? 0 : null);
  };
  check(1, 1, [false, false]);
  check(0, null, [true, false]);
  check(0, 1, [true, false]);
  check(0, 0, [true, false], 6);
  check(0, 0, [true, true]);
});

it("looks at the feet only where there is a gap under the middle", () => {
  const query = jest.spyOn(ColliderSpatialIndex.prototype, "query");
  const looks = (scene: readonly THREE.Object3D[]) => {
    query.mockClear();
    walk(scene, { x: 0, z: 4 }, ["KeyW"], 1, 60);
    return query.mock.calls.filter(([, , radius]) => radius < 0.2).length;
  };
  expect(looks([box(60, 0.04, 60, 0, HIGH, 0)])).toBe(0);
  expect(looks([bars(0.06, 0.005, 0)])).toBeGreaterThan(10);
});

/**
 * @jest-environment node
 *
 * What the graphics card shows where two bodies lie close together. The offset that settles
 * faces lying in one plane was measured in whole pixels of slope, so at any angle but straight
 * down a roof drew behind a body 1/16 in. under it. These draw real triangles with the viewer's
 * own materials, the way WebGL computes depth: corners rounded to a fraction of a pixel, and a
 * 24-bit depth. `depth-ties-webgl.test.ts` draws the same bodies with Chrome's software WebGL.
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId } from "@permitzip/bim-kernel";
import { SunCsmController } from "../src/csm-shadows";
import { linePull, roundsCoarsely } from "../src/depth-ties";
import type { RenderGroup, Solid } from "../src/native-geometry";
import { nearLimit } from "../src/near-limit";
import { prismsSolid, type PrismBlock } from "../src/prism-mesh";
import { mountVectorUnderlays, type VectorUnderlayBatch } from "../src/vector-underlays";
import { ModelViewer3D } from "../src/viewer";
import { FT, gradedSite, lowered } from "./fixtures/graded-site";

const WIDTH = 1200, HEIGHT = 800;
/** What rounds corners how, by the name WebGL gives it. */
const CARD = { name: "ANGLE (Example, Example Graphics Card)", cornersPerPx: 256 };
const SOFTWARE = { name: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)", cornersPerPx: 16 };
type Renderer = typeof CARD;

const ONE_DEPTH_STEP = 2 ** -24;
const SIXTEENTH_INCH = 25.4 / 16;
const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

interface Body { readonly group: RenderGroup; readonly block: PrismBlock }

/** The window as `at` (kernel mm) is seen from `distanceM` away, `elevationDeg` above the horizon. */
function look(at: THREE.Vector3Tuple, elevationDeg: number, distanceM: number, azimuthDeg = -65): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(45, WIDTH / HEIGHT, 0.15, 3000);
  const target = new THREE.Vector3(at[0] / 1000, at[2] / 1000, -at[1] / 1000);
  const e = THREE.MathUtils.degToRad(Math.min(elevationDeg, 89.99)), a = THREE.MathUtils.degToRad(azimuthDeg);
  camera.position.set(Math.cos(e) * Math.cos(a), Math.sin(e), -Math.cos(e) * Math.sin(a)).multiplyScalar(distanceM).add(target);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  return camera;
}

/** The camera as the viewer draws these bodies: its near limit out toward them. */
function drawing(bodies: readonly Body[], camera: THREE.PerspectiveCamera): THREE.PerspectiveCamera {
  const scene = new THREE.Scene();
  bodies.forEach(({ group, block }, i) => {
    const solid = prismsSolid(asElementId(`b${i}`), 0, group, [block])!;
    const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(solid.mesh!.positions, 3)));
    mesh.position.set(...solid.center);
    scene.add(mesh);
  });
  scene.updateMatrixWorld();
  camera.near = nearLimit(scene, camera);
  camera.updateProjectionMatrix();
  return camera;
}

function viewerMaterial(group: RenderGroup, renderer: Renderer): THREE.MeshStandardMaterial {
  const viewer = Object.assign(Object.create(ModelViewer3D.prototype) as { material(g: RenderGroup): THREE.MeshStandardMaterial }, { visualStyle: "shaded", materials: new Map(), lastAuthored: null, coarseCorners: roundsCoarsely(renderer.name) });
  return viewer.material(group);
}

/** How far back (m) a material's own shader sets a face, once it has undone the rounding. Null: it has no such shader. */
function trueSetBack(material: THREE.MeshStandardMaterial): number | null {
  const shader = { uniforms: {} as Record<string, { value: number }>, vertexShader: "", fragmentShader: "" };
  material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  return shader.uniforms.trueSetBack?.value ?? null;
}

/** How many sampled pixels each body shows in. */
function draw(bodies: readonly (Body | Solid)[], camera: THREE.PerspectiveCamera, renderer: Renderer): number[] {
  const STEP = 7;
  const cols = Math.floor(WIDTH / STEP), rows = Math.floor(HEIGHT / STEP);
  const nearest = new Float64Array(cols * rows).fill(1), shown = new Int32Array(cols * rows).fill(-1);
  bodies.forEach((item, body) => {
    const { group } = item;
    const solid = "block" in item ? prismsSolid(asElementId(`b${body}`), 0, group, [item.block]) : item;
    if (!solid?.mesh) throw new Error("expected a mesh");
    const { positions, indices } = solid.mesh;
    const material = viewerMaterial(group, renderer);
    const setBack = trueSetBack(material);
    const [factor, units] = material.polygonOffset ? [material.polygonOffsetFactor, material.polygonOffsetUnits] : [0, 0];
    const place = (i: number) => new THREE.Vector3().fromArray(positions, (indices[i] ?? 0) * 3).add(new THREE.Vector3(...solid.center));
    const corner = (i: number, faceNormal: THREE.Vector3) => {
      const at = place(i), ray = at.clone().sub(camera.position).normalize();
      const p = at.addScaledVector(ray, (setBack ?? 0) / Math.abs(ray.dot(faceNormal))).project(camera);
      const snap = (v: number) => Math.round(v * renderer.cornersPerPx) / renderer.cornersPerPx;
      const x = ((p.x + 1) / 2) * WIDTH, y = ((p.y + 1) / 2) * HEIGHT;
      return { x: snap(x), y: snap(y), z: Math.fround((p.z + 1) / 2), slidX: snap(x) - x, slidY: snap(y) - y };
    };
    for (let t = 0; t < indices.length; t += 3) {
      const faceNormal = new THREE.Triangle(place(t), place(t + 1), place(t + 2)).getNormal(new THREE.Vector3());
      const [a, b, c] = [corner(t, faceNormal), corner(t + 1, faceNormal), corner(t + 2, faceNormal)];
      const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
      if (area <= 0) continue;
      const slope = (k: "z" | "slidX" | "slidY") => [((b[k] - a[k]) * (c.y - a.y) - (c[k] - a[k]) * (b.y - a.y)) / area, ((c[k] - a[k]) * (b.x - a.x) - (b[k] - a[k]) * (c.x - a.x)) / area] as const;
      const [dx, dy] = slope("z"), [xx, xy] = slope("slidX"), [yx, yy] = slope("slidY");
      const offset = Math.max(Math.abs(dx), Math.abs(dy)) * factor + units * ONE_DEPTH_STEP;
      /** The depth lost to rounding, which the shader gives back: how far this point slid, times the face's slope. */
      const lost = (x: number, y: number) => (setBack === null ? 0 : dx * (a.slidX + xx * (x - a.x) + xy * (y - a.y)) + dy * (a.slidY + yx * (x - a.x) + yy * (y - a.y)));
      const cells = (lo: number, hi: number, count: number) => [Math.max(0, Math.ceil((lo - 0.5) / STEP)), Math.min(count - 1, Math.floor((hi - 0.5) / STEP))] as const;
      const [col0, col1] = cells(Math.min(a.x, b.x, c.x), Math.max(a.x, b.x, c.x), cols);
      const [row0, row1] = cells(Math.min(a.y, b.y, c.y), Math.max(a.y, b.y, c.y), rows);
      const right = (p: typeof a, q: typeof a, x: number, y: number) => (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x) >= 0;
      for (let row = row0; row <= row1; row++) for (let col = col0; col <= col1; col++) {
        const x = col * STEP + 0.5, y = row * STEP + 0.5;
        if (!right(a, b, x, y) || !right(b, c, x, y) || !right(c, a, x, y)) continue;
        const depth = Math.round((a.z + dx * (x - a.x) + dy * (y - a.y) + lost(x, y) + offset) / ONE_DEPTH_STEP) * ONE_DEPTH_STEP;
        const at = row * cols + col;
        if (depth <= nearest[at]!) { nearest[at] = depth; shown[at] = body; }
      }
    }
  });
  return bodies.map((_, i) => shown.filter((s) => s === i).length);
}

describe("a roof plate with a body 1/16 in. under its top", () => {
  // A 3-in-12 plate over insulation held just inside its edges, so any insulation seen from above shows through.
  const tilt = { at: { x: 0, y: 0 }, rise: { x: 0, y: 0.25 } };
  const plate = (group: RenderGroup): Body => ({ group, block: { outline: rect(0, 0, 12000, 8000), z0: 4000 - 1, z1: 4000, tilt0: tilt, tilt1: tilt } });
  const under: Body = { group: "furnishing", block: { outline: rect(300, 300, 11700, 7700), z0: 3980, z1: 4000 - SIXTEENTH_INCH, tilt0: tilt, tilt1: tilt } };

  it.each([["low", 10], ["middle", 35], ["high", 70], ["straight above", 90]])("shows the roof alone from a %s angle", (_, elevation) => {
    const camera = look([6000, 4000, 5000], elevation, 20);
    for (const renderer of [CARD, SOFTWARE]) for (const group of ["slab", "structure"] as const) {
      const [roof, body] = draw([plate(group), under], camera, renderer);
      expect(roof).toBeGreaterThan(500);
      expect(body).toBe(0);
    }
  });
});

describe("a 1.5 mm roof membrane 0.3 mm above tapered insulation", () => {
  const tilt = { at: { x: 0, y: 0 }, rise: { x: 0, y: 1 / 48 } };
  const membrane = (group: RenderGroup): Body => ({ group, block: { outline: rect(0, 0, 24000, 16000), z0: 6000.3, z1: 6001.8, tilt0: tilt, tilt1: tilt } });
  const insulation: Body = { group: "furnishing", block: { outline: rect(300, 300, 23700, 15700), z0: 5995, z1: 6000, tilt0: tilt, tilt1: tilt } };

  it.each([20, 30, 45, 60, 90].flatMap((distance) => [CARD, SOFTWARE].map((renderer) => [distance, renderer] as const)))("shows alone from %d m away on $name", (distance, renderer) => {
    for (const group of ["slab", "structure"] as const) for (const elevation of [10, 25, 55, 90]) {
      const bodies = [membrane(group), insulation];
      const [roof, body] = draw(bodies, drawing(bodies, look([12000, 8000, 6170], elevation, distance)), renderer);
      expect(roof).toBeGreaterThan(80);
      expect(body! / roof!).toBeLessThan(0.01);
    }
  });
});

describe.each(["fixed", "adaptive"])("faces in one plane keep their order with a %s near limit", (limit) => {
  const angles = [8, 25, 50, 90];
  /** `front` covers part of `back`'s face in the same plane, and shows whichever is drawn first. A few pixels differ along its outline. */
  function settles(front: Body, back: Body, at: THREE.Vector3Tuple, elevations: readonly number[]) {
    for (const renderer of [CARD, SOFTWARE]) for (const elevation of elevations) for (const distance of [15, 30]) {
      const camera = look(at, elevation, distance);
      if (limit === "adaptive") drawing([front, back], camera);
      const [alone] = draw([front], camera, renderer);
      const [first] = draw([front, back], camera, renderer);
      const [, second] = draw([back, front], camera, renderer);
      expect(alone).toBeGreaterThan(20);
      for (const shown of [first, second]) expect(shown! / alone!).toBeGreaterThan(0.95);
    }
  }
  const floor: Body = { group: "slab", block: { outline: rect(0, 0, 12000, 8000), z0: -300, z1: 0 } };

  it("a finish over a floor of the same height", () => {
    settles({ group: "furnishing", block: { outline: rect(2100, 1300, 9700, 6100), z0: -10, z1: 0 } }, floor, [6000, 4000, 0], angles);
  });
  it("a wall's outside face over a floor's edge", () => {
    settles({ group: "wall", block: { outline: rect(1300, 0, 9100, 200), z0: -290, z1: 3000 } }, floor, [6000, 0, 1000], [8, 25]);
  });
  it("a wall's outside face over a flush beam", () => {
    settles({ group: "wall", block: { outline: rect(1300, 0, 9100, 200), z0: -290, z1: 3000 } }, { ...floor, group: "structure" }, [6000, 0, 1000], [8, 25]);
  });
  it("a column's face over a floor's edge", () => {
    settles({ group: "structure", block: { outline: rect(3000, 0, 5600, 600), z0: -290, z1: 3000 } }, floor, [6000, 0, 1000], [8, 25]);
  });
});

describe("a slab built to finished grade", () => {
  beforeAll(() => installFirstPartyAddOns());

  it.each([["flat", 0], ["sloped", 0.05]])("shows whole over %s ground, whichever is drawn first", (_, pitch) => {
    const { ground, slab } = gradedSite(pitch, 0);
    for (const renderer of [CARD, SOFTWARE]) for (const elevation of [8, 25, 50, 90]) for (const distance of [4, 8, 60]) {
      const camera = look([5 * FT, 5 * FT, 5 * FT * pitch], elevation, distance);
      const [clear] = draw([slab, lowered(ground)], camera, renderer);
      const [first, around] = draw([slab, ground], camera, renderer);
      const [, second] = draw([ground, slab], camera, renderer);
      for (const shown of [first, second]) expect(Math.abs(shown! - clear!)).toBeLessThanOrEqual(Math.max(3, 0.2 * clear!));
      if (distance < 60) for (const shown of [clear, around]) expect(shown).toBeGreaterThan(20);
    }
  });

  it("shows when its top is 6 in. above the ground, and bare ground shows whole at its true height", () => {
    const { ground, slab, heights } = gradedSite(0, 152.4);
    const camera = look([5 * FT, 5 * FT, 0], 50, 8);
    const [bare] = draw([ground], camera, CARD);
    const [raised, around] = draw([slab, ground], camera, CARD);
    expect(raised).toBeGreaterThan(100);
    expect(bare).toBeGreaterThan(raised! + around! - 20);
    expect(new Set(heights)).toEqual(new Set([0]));
  });
});

describe("the sun's shadow cascades", () => {
  const sync = { camera: new THREE.PerspectiveCamera(), sunDirection: new THREE.Vector3(1, 2, 1), sunColorHex: 0xffffff, sunIntensity: 3, cascades: 3, maxFarM: 120, shadowMapSize: 1024 };

  it("leave a software-drawn material its true depth, while they are on and after", () => {
    const scene = new THREE.Scene(), sun = new SunCsmController(), material = viewerMaterial("slab", SOFTWARE);
    const setBack = trueSetBack(material);
    expect(setBack).toBeGreaterThan(0);
    sun.sync({ ...sync, scene, enabled: true });
    sun.setupMaterial(material);
    expect(material.defines?.USE_CSM).toBe(1);
    expect(trueSetBack(material)).toBe(setBack);
    sun.sync({ ...sync, scene, enabled: false });
    expect(material.defines?.USE_CSM).toBeUndefined();
    expect(trueSetBack(material)).toBe(setBack);
  });
});

describe("plan lines on a floor", () => {
  const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  it.each([4, 10, 35, 70, 90].flatMap((elevation) => [0.15, 4].map((near) => [elevation, near])))("stay in front of it seen from %d degrees, drawn from %d m on", (elevation, near) => {
    const camera = look([6000, 4000, 0], elevation, 30);
    camera.near = near;
    camera.updateProjectionMatrix();
    const pull = linePull(floor, camera, WIDTH, HEIGHT);
    const ray = new THREE.Raycaster();
    const depthAt = (x: number, y: number) => {
      ray.setFromCamera(new THREE.Vector2(x, y), camera);
      return ray.ray.intersectPlane(floor, new THREE.Vector3())!.project(camera).z;
    };
    // A line's pixel can sit half a pixel off the line, over floor that is nearer.
    for (const [x, y] of [[0, 0], [0.2, -0.1], [-0.2, 0.05]] as const) {
      expect(depthAt(x, y) - pull).toBeLessThan(depthAt(x, y - 1 / HEIGHT));
    }
    // No farther forward than two pixels of floor.
    expect(depthAt(0, 0) - pull).toBeGreaterThan(depthAt(0, -4 / HEIGHT) - 1e-6);
  });

  it("are drawn that way, except in front of the model, where nothing hides them", () => {
    const batch = (foreground: boolean): VectorUnderlayBatch => ({ underlayId: "u", name: "Plan", segmentCount: 1, positions: new Float32Array([0, 0, 0, 5, 0, 0]), colors: new Float32Array(6), opacity: 1, foreground, normal: [0, 1, 0] });
    const root = new THREE.Group();
    mountVectorUnderlays(root, [batch(false), batch(true)], 11);
    const renderer = { getRenderTarget: () => null, getDrawingBufferSize: (v: THREE.Vector2) => v.set(WIDTH, HEIGHT) } as unknown as THREE.WebGLRenderer;
    const [behind, front] = root.children.map((child) => {
      const lines = child as THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
      const shader = { uniforms: {} as Record<string, { value: number }>, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: "" };
      lines.material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, renderer);
      lines.onBeforeRender(renderer, new THREE.Scene(), look([0, 0, 0], 20, 30), lines.geometry, lines.material, root);
      return { pull: shader.uniforms.linePull?.value, moved: shader.vertexShader.includes("gl_Position.z -= linePull") };
    });
    expect(behind?.pull).toBeCloseTo(linePull(floor, look([0, 0, 0], 20, 30), WIDTH, HEIGHT), 12);
    expect(behind?.moved).toBe(true);
    expect(front).toEqual({ pull: undefined, moved: false });
  });
});

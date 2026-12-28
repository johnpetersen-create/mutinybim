/** The page `depth-ties-webgl.test.ts` opens in Chrome: the real viewer draws two bodies, and the pixels of each are counted. */
import * as THREE from "three";
import { asElementId } from "@permitzip/bim-kernel";
import type { RenderGroup, Solid } from "../../src/native-geometry";
import { prismsSolid, type PrismBlock } from "../../src/prism-mesh";
import { ModelViewer3D } from "../../src/viewer";

/** What the page is asked to draw, and what it answers. The test reads both as JSON. */
export interface Look { readonly at: readonly [number, number, number]; readonly elevationDeg: number; readonly distanceM: number; readonly closeBy: boolean; /** Seen from exactly here instead, model millimetres. */ readonly eye?: readonly [number, number, number]; /** Reads the bodies' bumps, which light alone needs. */ readonly bumps?: boolean }
export interface Body { readonly group: RenderGroup; readonly block: PrismBlock }
/** A body the model drew itself: its triangles about `center`, scene metres. */
export interface Drawn { readonly group: RenderGroup; readonly center: Solid["center"]; readonly positions: readonly number[]; readonly indices: readonly number[] }
export interface Shot { readonly first: Body | Drawn; readonly second: Body | Drawn; readonly look: Look }
export interface Seen { readonly renderer: string; readonly near: readonly number[]; readonly shots: readonly (readonly [number, number])[] }

/** The parts of the viewer a test turns by hand. */
interface Inside {
  readonly scene: THREE.Scene;
  readonly origin: { visible: boolean };
  readonly nativeRoot: THREE.Group;
  readonly perspective: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  renderDirty: boolean;
  paused: boolean;
  material(group: RenderGroup): THREE.MeshStandardMaterial;
  solidMesh(solid: Solid, material: THREE.Material): THREE.Mesh;
  tick(): void;
}

const WIDTH = 1200, HEIGHT = 800;

const solidOf = (elementId: Solid["elementId"], { group, center, positions, indices }: Drawn): Solid => ({
  elementId, version: 0, group, shape: "mesh", center, size: [1, 1, 1], yaw: 0, mesh: { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) },
});

/** Calls `drawing` before each shot, so the test knows which one it's on. */
export async function drawShots(shots: readonly Shot[], drawing: (shot: number) => Promise<unknown>): Promise<Seen> {
  const page = document.createElement("div");
  page.style.cssText = `position:fixed;inset:0;width:${WIDTH}px;height:${HEIGHT}px`;
  document.body.append(page);
  const viewer = new ModelViewer3D(page, { workerUrl: "" });
  viewer.setPaused(true);
  viewer.setVisualStyle("shaded");
  const inside = viewer as unknown as Inside;
  const gl = inside.renderer.getContext();
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
  const near: number[] = [];
  inside.scene.onBeforeRender = (_renderer, _scene, camera) => { near.push((camera as THREE.PerspectiveCamera).near); };
  // Only the bodies' own glow is seen: red for the first, green for the second.
  inside.renderer.toneMapping = THREE.NoToneMapping;
  inside.scene.environment = null;
  inside.origin.visible = false;
  inside.scene.background = new THREE.Color(0);
  inside.scene.traverse((object) => { if (object instanceof THREE.Light) object.visible = false; });
  // The bodies are black but for their glow, so this adds nothing. It has their bumps read, and those can spoil the color.
  const lit = new THREE.HemisphereLight(0xffffff, 0xffffff, 1);
  // Nothing to see, but it holds the near limit in, as a marker right by the camera does.
  const closeBy = new THREE.Sprite(new THREE.SpriteMaterial({ opacity: 0, transparent: true, depthWrite: false }));

  const seen: [number, number][] = [];
  for (const { first, second, look: { at: [x, y, z], elevationDeg, distanceM, closeBy: held, eye, bumps } } of shots) {
    await drawing(seen.length);
    inside.nativeRoot.clear();
    [first, second].forEach((body, i) => {
      const { group } = body, id = asElementId(`b${i}`);
      const material = inside.material(group);
      material.map = null;
      // A see-through body still draws last and writes no depth. Only its color is made plain enough to count.
      material.opacity = 1;
      material.color.set(0);
      material.emissive.set(i === 0 ? 0xff0000 : 0x00ff00);
      material.needsUpdate = true;
      const mesh = inside.solidMesh("block" in body ? prismsSolid(id, 0, group, [body.block])! : solidOf(id, body), material);
      mesh.renderOrder = i;
      inside.nativeRoot.add(mesh);
    });
    const e = THREE.MathUtils.degToRad(Math.min(elevationDeg, 89.9)), a = THREE.MathUtils.degToRad(-65), d = distanceM * 1000;
    await viewer.setCamera3d({ eye: eye ? { x: eye[0], y: eye[1], z: eye[2] } : { x: x + Math.cos(e) * Math.cos(a) * d, y: y + Math.cos(e) * Math.sin(a) * d, z: z + Math.sin(e) * d }, target: { x, y, z }, up: { x: 0, y: 0, z: 1 }, fovDeg: eye ? 70 : 45, orthoHeightMm: 30_000 }, false);
    closeBy.position.copy(inside.perspective.position).add(inside.perspective.getWorldDirection(new THREE.Vector3()));
    if (held) inside.scene.add(closeBy);
    else closeBy.removeFromParent();
    if (bumps) inside.scene.add(lit);
    else lit.removeFromParent();
    inside.renderDirty = true;
    // The viewer keeps the last picture until a new material's shaders are built, and stays dirty meanwhile.
    while (inside.renderDirty) {
      await new Promise((done) => { setTimeout(done); });
      inside.paused = false;
      inside.tick();
      inside.paused = true;
    }
    if (gl.isContextLost()) throw new Error("the browser dropped the drawing");
    gl.readPixels(0, 0, WIDTH, HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let red = 0, green = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      // A smoothed edge goes to the body that covers more of it.
      if (Math.max(pixels[i]!, pixels[i + 1]!) < 100) continue;
      if (pixels[i]! > pixels[i + 1]!) red++;
      else green++;
    }
    seen.push([red, green]);
  }
  const named = gl.getExtension("WEBGL_debug_renderer_info");
  return { renderer: String(gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER)), near, shots: seen };
}
